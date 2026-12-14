using System.Net;
using System.Text;
using System.Text.Json;
using BookingLab.Auth;
using BookingLab.Payments;
using Microsoft.Extensions.Configuration;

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
var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
{
    ["BankAuth:TokenEndpoint"] = "https://identity.invalid/token",
    ["BankAuth:ClientId"] = "booking-worker",
    ["BankAuth:ClientSecret"] = "stub-pay",
    ["BankAuth:ProvisionClientId"] = "booking-provisioner",
    ["BankAuth:ProvisionClientSecret"] = "stub-provision",
}).Build();
Func<HttpRequestMessage, HttpResponseMessage> Token(string identity, string secret, string access) => request =>
{
    var form = request.Content!.ReadAsStringAsync().GetAwaiter().GetResult();
    Expect(request.RequestUri!.AbsoluteUri == "https://identity.invalid/token", "configured token endpoint");
    Expect(form.Contains("grant_type=client_credentials") && form.Contains("client_id=" + identity) &&
        form.Contains("client_secret=" + secret), "exact machine identity used");
    return Response(HttpStatusCode.OK, new { access_token = access, token_type = "Bearer", expires_in = 300 });
};
using var authReplies = new QueueHandler([
    Token("booking-worker","stub-pay","pay1"),
    Token("booking-worker","stub-pay","pay2"),
    Token("booking-provisioner","stub-provision","provision1"),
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
Expect(authReplies.Remaining == 0, "tokens cached and renewed as expected");
Console.WriteLine("PASS: bank idempotency, status correlation, ambiguous errors, and refund replay.");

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
