using System.Net;
using System.Text;
using System.Text.Json;
using BookingLab.Auth;
using BookingLab.Payments;
using Microsoft.Extensions.Configuration;

await BookingCacheChecks.Run();

var work = Guid.Parse("565aa63f-f088-4ead-9985-620f5286be32");
var bank = Guid.Parse("68758242-c30e-4404-a7e4-f8cd67383766");
var seed = new PaymentClaim(work, 1_234, 100, 200, "late", "pay", null, null);
var checkedPost = 0;
async Task<BankOutcome> Run(PaymentClaim claim, params Func<HttpRequestMessage, HttpResponseMessage>[] replies)
{
    using var handler = new QueueHandler(replies);
    using var http = new HttpClient(handler) { BaseAddress = new Uri("http://bank:8080") };
    var outcome = await new BankClient(http).Reconcile(claim, CancellationToken.None);
    Expect(handler.Remaining == 0, "expected all requests to run");
    return outcome;
}
HttpResponseMessage Submit(HttpRequestMessage req, HttpStatusCode status, object payload)
{
    Expect(req.Method == HttpMethod.Post && req.RequestUri!.AbsolutePath == "/api/transfers", "submission URL");
    Expect(req.Headers.GetValues("Idempotency-Key").Single() == work.ToString("D"), "immutable submission key");
    using var json = JsonDocument.Parse(req.Content!.ReadAsStringAsync().GetAwaiter().GetResult());
    Expect(json.RootElement.GetProperty("amount").GetInt64() == seed.Amount &&
        json.RootElement.GetProperty("fromAccount").GetInt64() == seed.FromAccount &&
        json.RootElement.GetProperty("toAccount").GetInt64() == seed.ToAccount &&
        json.RootElement.GetProperty("mode").GetString() == seed.Mode, "immutable submission fields");
    checkedPost++;
    return Response(status, payload);
}
HttpResponseMessage Get(HttpRequestMessage req, string state, Guid? id = null)
{
    Expect(req.Method == HttpMethod.Get && req.RequestUri!.AbsolutePath == $"/api/transfers/{bank:D}", "status URL");
    return Response(HttpStatusCode.OK, new { id = id ?? bank, state });
}
Expect(await Run(seed, req => Submit(req, HttpStatusCode.ServiceUnavailable, new { })) == new BankOutcome("Unknown", null), "lost submission remains unknown");
Expect(await Run(seed, req => Submit(req, HttpStatusCode.Accepted, new { id = bank }), req => Get(req, "Settled")) ==
    new BankOutcome("Settled", bank) && checkedPost == 2, "repeat original key and reconcile settlement");
Expect(await Run(seed, req => Submit(req, HttpStatusCode.Conflict, new { })) == new BankOutcome("Rejected", null), "explicit submit conflict");
Expect(await Run(seed with { BankTransferId = bank }, req => Get(req, "Pending")) == new BankOutcome("Pending", bank), "known transfer only polled");
Expect(await Run(seed with { BankTransferId = bank }, req => Get(req, "RestoredUnconfirmed")) == new BankOutcome("Unknown", bank), "bank restoration is ambiguous");
Expect(await Run(seed with { BankTransferId = bank }, req => Get(req, "Settled", Guid.NewGuid())) == new BankOutcome("Unknown", bank), "mismatched bank response is never applied");
var refund = seed with { Operation = "refund", BankTransferId = bank };
Expect(await Run(refund, req => Get(req, "Returned")) == new BankOutcome("Returned", bank), "already returned is not submitted again");
Func<HttpRequestMessage, HttpResponseMessage> Return(HttpStatusCode status, string state) => req =>
{
    Expect(req.Method == HttpMethod.Post && req.RequestUri!.AbsolutePath == $"/api/transfers/{bank:D}/return", "return URL");
    return Response(status, new { id = bank, state });
};
Expect(await Run(refund, req => Get(req, "Settled"), Return(HttpStatusCode.Conflict, "Settled")) == new BankOutcome("Unknown", bank), "return conflict is ambiguous");
Expect(await Run(refund, req => Get(req, "Settled"), Return(HttpStatusCode.OK, "Returned")) == new BankOutcome("Returned", bank), "successful refund");
var compensate = seed with { Operation = "compensate" };
Expect(await Run(compensate, req => Submit(req, HttpStatusCode.Accepted, new { id = bank }), req => Get(req, "Settled")) ==
    new BankOutcome("Returned", bank), "host-funded compensation maps receipt to refund");
Expect(await Run(compensate with { BankTransferId = bank }, req => Get(req, "Returned")) ==
    new BankOutcome("Unknown", bank), "return of a compensation is not proof of guest refund");
var reservation = Guid.Parse("1642ad91-e24c-45b0-a65c-3a4b67a38c6a");
var checkout = seed with { Operation = "checkout", ReservationId = reservation, FromAccount = 0, ToAccount = 0 };
async Task<BankOutcome> Checkout(PaymentClaim claim, params Func<HttpRequestMessage, HttpResponseMessage>[] replies)
{
    using var handler = new QueueHandler(replies);
    using var http = new HttpClient(handler) { BaseAddress = new Uri("https://bank.invalid") };
    var result = await new HostedBankClient(http).Reconcile(claim, CancellationToken.None);
    Expect(handler.Remaining == 0, "hosted request count");
    return result;
}
HttpResponseMessage CreateIntent(HttpRequestMessage req, HttpStatusCode code, object value)
{
    Expect(req.Method == HttpMethod.Post && req.RequestUri!.AbsolutePath == "/api/payment-intents", "intent creation URL");
    Expect(req.Headers.GetValues("Idempotency-Key").Single() == work.ToString("D"), "checkout retry preserves job ID");
    using var json = JsonDocument.Parse(req.Content!.ReadAsStringAsync().GetAwaiter().GetResult());
    Expect(json.RootElement.GetProperty("amount").GetInt64() == seed.Amount &&
        json.RootElement.GetProperty("currency").GetString() == "EUR" &&
        json.RootElement.GetProperty("bookingReference").GetString() == reservation.ToString("D") &&
        json.RootElement.EnumerateObject().Count() == 3, "no payer identity or bank credentials in creation request");
    return Response(code, value);
}
HttpResponseMessage IntentStatus(HttpRequestMessage req, string status, long? amount = null, Guid? id = null, Guid? refId = null)
{
    Expect(req.Method == HttpMethod.Get && req.RequestUri!.AbsolutePath == $"/api/payment-intents/{bank:D}", "poll bank intent only");
    return Response(HttpStatusCode.OK, new { id = id ?? bank, amount = amount ?? seed.Amount, currency = "EUR", status, bookingReference = refId ?? reservation });
}
var awaiting = new { id = bank, amount = seed.Amount, currency = "EUR", status = "AwaitingApproval", bookingReference = reservation };
Expect(await Checkout(checkout, r => CreateIntent(r, HttpStatusCode.ServiceUnavailable, new { })) ==
    new BankOutcome("Unknown", null), "unknown intent creation can be repeated only with original immutable key");
Expect(await Checkout(checkout, r => CreateIntent(r, HttpStatusCode.Conflict, new { })) ==
    new BankOutcome("Unknown", null), "bank conflict is not proof of declined consent");
Expect(await Checkout(checkout, r => CreateIntent(r, HttpStatusCode.Created, awaiting)) ==
    new BankOutcome("AwaitingApproval", bank), "creating intent awaits approval");
var knownIntent = checkout with { BankTransferId = bank };
foreach (var state in new[] { "AwaitingApproval", "Pending", "Settled", "Rejected", "Expired", "Returned" })
    Expect(await Checkout(knownIntent, r => IntentStatus(r, state)) == new BankOutcome(state, bank),
        "status must be reported from bank: " + state);
Expect(await Checkout(knownIntent, r => IntentStatus(r, "Settled", amount: 99)) ==
    new BankOutcome("Unknown", bank), "wrong amount is not settlement");
Expect(await Checkout(knownIntent, r => IntentStatus(r, "Settled", id: Guid.NewGuid())) ==
    new BankOutcome("Unknown", bank), "different bank intent is not settlement");
Expect(await Checkout(knownIntent, r => IntentStatus(r, "Settled", refId: Guid.NewGuid())) ==
    new BankOutcome("Unknown", bank), "different booking reference is not settlement");

var dispositionId = Guid.Parse("2876f676-99dc-4276-93cc-be8bb4ff1b73");
var movement = Guid.Parse("7ac62f26-5529-4be6-ac0a-f29e807f3be3");
var hostedRefund = knownIntent with { Operation = "hostrefund" };
var hostedPayout = knownIntent with { Operation = "hostpayout", ToAccount = 299999999781 };
HttpResponseMessage Disposition(HttpRequestMessage req, string operation, string status, HttpStatusCode code = HttpStatusCode.OK, bool submit = true, Guid? id = null, long? amount = null, string? kind = null, bool includeMovement = true)
{
    Expect(req.RequestUri!.AbsolutePath == "/api/payment-intents/" + bank.ToString("D") + "/" + (submit ? operation : "disposition"),
        "disposition stays anchored to the original intent");
    Expect(req.Method == (submit ? HttpMethod.Post : HttpMethod.Get), "correct method for disposition");
    if (submit)
    {
        Expect(req.Headers.GetValues("Idempotency-Key").Single() == work.ToString("D"), "stable disposition idempotency key");
        using var body = JsonDocument.Parse(req.Content!.ReadAsStringAsync().GetAwaiter().GetResult());
        if (operation == "refund") Expect(!body.RootElement.EnumerateObject().Any(), "refund does not specify a destination");
        else Expect(body.RootElement.EnumerateObject().Count() == 1 &&
            body.RootElement.GetProperty("hostAccount").GetInt64() == hostedPayout.ToAccount, "only configured host recipient");
    }
    return Response(code, new
    {
        id = id ?? dispositionId, kind = kind ?? operation, amount = amount ?? seed.Amount,
        currency = "EUR", status, transferId = includeMovement ? movement : (Guid?)null,
    });
}
Expect(await Checkout(hostedRefund, r => Disposition(r, "refund", "Pending", HttpStatusCode.ServiceUnavailable)) ==
    new BankOutcome("Unknown", bank), "lost refund result is not guessed");
Expect(await Checkout(hostedRefund, r => Disposition(r, "refund", "Pending", HttpStatusCode.Accepted)) ==
    new BankOutcome("Pending", bank, dispositionId, movement), "refund can safely retry its unchanging key");
Expect(await Checkout(hostedPayout, r => Disposition(r, "payout", "Pending", HttpStatusCode.Conflict)) ==
    new BankOutcome("Unknown", bank), "conflict isn't a bank movement or rejection");
Expect(await Checkout(hostedPayout, r => Disposition(r, "payout", "Pending", HttpStatusCode.Accepted)) ==
    new BankOutcome("Pending", bank, dispositionId, movement), "payout job submits to configured host once");
var knownRefund = hostedRefund with { BankDispositionId = dispositionId };
foreach (var state in new[] { "Pending", "Settled", "Rejected", "Returned" })
    Expect(await Checkout(knownRefund, r => Disposition(r, "refund", state, submit: false)) ==
        new BankOutcome(state, bank, dispositionId, movement), "status polls, not further transfers: " + state);
Expect(await Checkout(knownRefund, r => Disposition(r, "refund", "Settled", submit: false, kind: "payout")) ==
    new BankOutcome("Unknown", bank, dispositionId), "opposite disposition cannot satisfy a refund");
Expect(await Checkout(knownRefund, r => Disposition(r, "refund", "Settled", submit: false, id: Guid.NewGuid())) ==
    new BankOutcome("Unknown", bank, dispositionId), "wrong disposition ID cannot finalize");
Expect(await Checkout(knownRefund, r => Disposition(r, "refund", "Settled", submit: false, amount: 99)) ==
    new BankOutcome("Unknown", bank, dispositionId), "wrong disposition amount cannot finalize");
Expect(await Checkout(knownRefund, r => Disposition(r, "refund", "Settled", submit: false, includeMovement: false)) ==
    new BankOutcome("Unknown", bank, dispositionId), "settlement requires bank transfer ID");

var fixedBankConfig = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
{
    ["BANK_API_URL"] = "https://bank.example/",
    ["BANK_TOKEN_ENDPOINT"] = "https://auth.bank.example/realms/banking-lab/protocol/openid-connect/token",
    ["BANK_MERCHANT_CONFIGURED"] = "true",
    ["BOOKING_BANK_RETURN_URL"] = "https://booking.example/payment-return",
}).Build();
Expect(HostedBankConnection.IsConfigured(fixedBankConfig), "a configured Book app need not probe whether the bank is online");
var bookingReturn = HostedBankConnection.ReturnUrl(fixedBankConfig);
using (var callbackReplies = new QueueHandler([req =>
{
    using var body = JsonDocument.Parse(req.Content!.ReadAsStringAsync().GetAwaiter().GetResult());
    Expect(body.RootElement.GetProperty("returnUrl").GetString() == bookingReturn, "fixed Booking callback is sent from configuration");
    Expect(body.RootElement.EnumerateObject().Count() == 4, "only merchant intent fields including configured callback");
    return Response(HttpStatusCode.Created, awaiting);
}]))
using (var fixedBank = new HttpClient(callbackReplies) { BaseAddress = HostedBankConnection.Api(fixedBankConfig) })
    Expect(await new HostedBankClient(fixedBank, bookingReturn).Reconcile(checkout, CancellationToken.None) ==
        new BankOutcome("AwaitingApproval", bank), "hosted callback does not change bank intent semantics");
fixedBankConfig["BANK_MERCHANT_CONFIGURED"] = "";
Expect(!HostedBankConnection.IsConfigured(fixedBankConfig), "unconfigured merchant does not hold inventory");
fixedBankConfig["BANK_MERCHANT_CONFIGURED"] = "true";
fixedBankConfig["BOOKING_BANK_RETURN_URL"] = "https://booking.example/payment-return?override=1";
Expect(!HostedBankConnection.IsConfigured(fixedBankConfig), "bad fixed return URL cannot enable payments");
fixedBankConfig["BOOKING_BANK_RETURN_URL"] = "";
fixedBankConfig["BANK_API_URL"] = "http://host.docker.internal:8081";
Expect(!HostedBankConnection.IsConfigured(fixedBankConfig), "unencrypted bank requires separate opt-in");
fixedBankConfig["BANK_ALLOW_INSECURE_HTTP"] = "true";
Expect(HostedBankConnection.IsConfigured(fixedBankConfig), "host gateway development address works when opted in");
fixedBankConfig["BANK_API_URL"] = "http://bank.example:8081";
Expect(!HostedBankConnection.IsConfigured(fixedBankConfig), "local opt-in never permits arbitrary HTTP Bank server");

var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
{
    ["BankAuth:TokenEndpoint"] = "https://identity.invalid/token",
    ["BankAuth:ClientId"] = "booking-worker",
    ["BankAuth:ClientSecret"] = "stub-pay",
    ["BankAuth:ProvisionClientId"] = "booking-provisioner",
    ["BankAuth:ProvisionClientSecret"] = "stub-provision",
    ["BANK_TOKEN_ENDPOINT"] = "https://bank-identity.invalid/token",
    ["BANK_MERCHANT_CLIENT_ID"] = "booking-checkout",
    ["BANK_MERCHANT_CLIENT_SECRET"] = "stub-checkout",
}).Build();
Func<HttpRequestMessage, HttpResponseMessage> Token(string identity, string secret, string access) => request =>
{
    var form = request.Content!.ReadAsStringAsync().GetAwaiter().GetResult();
    Expect(request.RequestUri!.AbsoluteUri == (identity == "booking-checkout"
        ? "https://bank-identity.invalid/token" : "https://identity.invalid/token"), "configured token endpoint");
    Expect(form.Contains("grant_type=client_credentials") && form.Contains("client_id=" + identity) &&
        form.Contains("client_secret=" + secret), "exact machine identity used");
    return Response(HttpStatusCode.OK, new { access_token = access, token_type = "Bearer", expires_in = 300 });
};
using var authReplies = new QueueHandler([
    Token("booking-worker","stub-pay","pay1"),
    Token("booking-worker","stub-pay","pay2"),
    Token("booking-provisioner","stub-provision","provision1"),
    Token("booking-checkout","stub-checkout","checkout1"),
    Token("booking-checkout","stub-checkout","checkout2"),
]);
var identityFactory = new IdentityFactory(authReplies);
var identities = new BankMachineTokens(identityFactory, configuration, TimeProvider.System);
using var paymentHandler = new BankBearerHandler(identities, BankMachineTokens.Payment)
{
    InnerHandler = new QueueHandler([
        r => { Expect(r.Headers.Authorization?.Parameter == "pay1", "first payment token"); return Response(HttpStatusCode.OK, new { }); },
        r => CheckRetry(r, "pay1", HttpStatusCode.Unauthorized),
        r => CheckRetry(r, "pay2", HttpStatusCode.OK),
    ]),
};
HttpResponseMessage CheckRetry(HttpRequestMessage req, string access, HttpStatusCode response)
{
    Expect(req.Headers.Authorization?.Parameter == access, "cached or refreshed bearer");
    Expect(req.Headers.GetValues("Idempotency-Key").Single() == work.ToString("D"), "401 keeps idempotency key");
    Expect(req.Content!.ReadAsStringAsync().GetAwaiter().GetResult() == "{\"amount\":1234}", "401 keeps body");
    return Response(response, new { });
}
using var payments = new HttpClient(paymentHandler) { BaseAddress = new Uri("https://bank.invalid") };
using var probe = await payments.GetAsync("api/transfers");
using var retryMessage = new HttpRequestMessage(HttpMethod.Post, "api/transfers")
{
    Content = new StringContent("{\"amount\":1234}", Encoding.UTF8, "application/json"),
};
retryMessage.Headers.Add("Idempotency-Key", work.ToString("D"));
using var retried = await payments.SendAsync(retryMessage);
Expect(retried.StatusCode == HttpStatusCode.OK, "refresh once on 401 for a previously used token");
var provisionToken = await identities.Get(BankMachineTokens.Provision, null, CancellationToken.None);
Expect(provisionToken.Value == "provision1" && !provisionToken.Reused, "separate provision token");
using var checkoutHandler = new BankBearerHandler(identities, BankMachineTokens.Checkout)
{
    InnerHandler = new QueueHandler([
        r =>
        {
            Expect(r.Headers.Authorization?.Parameter == "checkout1", "standalone bank identity bearer");
            return CreateIntent(r, HttpStatusCode.Unauthorized, new { });
        },
        r =>
        {
            Expect(r.Headers.Authorization?.Parameter == "checkout2", "refresh once even on first hosted request");
            return CreateIntent(r, HttpStatusCode.Created, awaiting);
        },
    ]),
};
using var standalone = new HttpClient(checkoutHandler) { BaseAddress = new Uri("https://bank.invalid") };
Expect(await new HostedBankClient(standalone).Reconcile(checkout, CancellationToken.None) ==
    new BankOutcome("AwaitingApproval", bank), "hosted idempotency retained across token refresh");
Expect(authReplies.Remaining == 0, "tokens cached and renewed as expected");
Console.WriteLine("PASS: bank idempotency, status correlation, ambiguous errors, refund replay, hosted payer consent, and bank-anchored dispositions.");

static void Expect(bool condition, string message)
{
    if (!condition) throw new Exception(message);
}

static HttpResponseMessage Response(HttpStatusCode status, object payload) => new(status)
{
    Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
};

sealed class QueueHandler(IEnumerable<Func<HttpRequestMessage, HttpResponseMessage>> replies) : HttpMessageHandler
{
    private readonly Queue<Func<HttpRequestMessage, HttpResponseMessage>> queue = new(replies);
    public int Remaining => queue.Count;
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
        Task.FromResult(queue.Dequeue()(request));
}

sealed class IdentityFactory(HttpMessageHandler endpoint) : IHttpClientFactory
{
    public HttpClient CreateClient(string name) =>
        name == BankMachineTokens.Identity ? new HttpClient(endpoint, false) : throw new InvalidOperationException(name);
}
