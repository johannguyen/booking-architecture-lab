using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace BookingLab.Payments;

internal sealed class HostedBankClient(HttpClient client, string? returnUrl = null)
{
    private sealed record CreateIntent(long Amount, string Currency, string BookingReference,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ReturnUrl);

    private sealed record Intent(Guid Id, long Amount, string? Currency, string? Status, Guid BookingReference);

    private sealed record Disposition(Guid Id, string? Kind, long Amount, string? Currency, string? Status, Guid? TransferId);

    internal Task<BankOutcome> Reconcile(PaymentClaim claim, CancellationToken token) => claim.Operation switch
    {
        "hostrefund" => ReconcileDisposition(claim, "refund", token),
        "hostpayout" => ReconcileDisposition(claim, "payout", token),
        _ => ReconcileIntent(claim, token),
    };

    private async Task<BankOutcome> ReconcileDisposition(PaymentClaim claim, string operation, CancellationToken token)
    {
        var known = claim.BankDispositionId;
        BankOutcome Unknown() => new("Unknown", claim.BankTransferId, known);
        if (claim.Id == Guid.Empty || claim.BankTransferId is not { } intent || intent == Guid.Empty ||
            claim.Amount <= 0 || (operation == "payout" && claim.ToAccount <= 0))
            return Unknown();

        try
        {
            using var request = known.HasValue
                ? new HttpRequestMessage(HttpMethod.Get, $"api/payment-intents/{intent:D}/disposition")
                : new HttpRequestMessage(HttpMethod.Post, $"api/payment-intents/{intent:D}/{operation}");
            if (!known.HasValue)
            {
                request.Headers.Add("Idempotency-Key", claim.Id.ToString("D"));
                request.Content = operation == "payout"
                    ? JsonContent.Create(new { hostAccount = claim.ToAccount }, options: BankClient.Json)
                    : JsonContent.Create(new { }, options: BankClient.Json);
            }
            using var response = await client.SendAsync(request, token);
            // 409/404 can be lease races or temporarily unknown bank state. Never treat HTTP errors as
            // a debit/refund or create a competing disposition with a different idempotency key.
            if (!response.IsSuccessStatusCode) return Unknown();
            var disposition = await response.Content.ReadFromJsonAsync<Disposition>(BankClient.Json, token);
            if (disposition is null || disposition.Id == Guid.Empty ||
                (known.HasValue && disposition.Id != known.Value) ||
                !string.Equals(disposition.Kind, operation, StringComparison.OrdinalIgnoreCase) ||
                disposition.Amount != claim.Amount || disposition.Currency != "EUR")
                return Unknown();
            var validTransfer = disposition.TransferId is { } transfer && transfer != Guid.Empty;
            if ((disposition.Status is "Settled" or "Rejected" or "Returned") && !validTransfer)
                return new("Unknown", intent, disposition.Id);
            return new(disposition.Status is "Pending" or "Settled" or "Rejected" or "Returned"
                ? disposition.Status : "Unknown", intent, disposition.Id, validTransfer ? disposition.TransferId : null);
        }
        catch (Exception ex) when (!token.IsCancellationRequested &&
            ex is HttpRequestException or JsonException or NotSupportedException or IOException or OperationCanceledException)
        {
            return Unknown();
        }
    }

    private async Task<BankOutcome> ReconcileIntent(PaymentClaim claim, CancellationToken token)
    {
        var known = claim.BankTransferId;
        if (claim.Operation != "checkout" || claim.Id == Guid.Empty || claim.Amount <= 0 ||
            claim.ReservationId is not { } bookingId || bookingId == Guid.Empty)
            return new("Unknown", known);

        try
        {
            if (known is not { } id)
            {
                using var submit = new HttpRequestMessage(HttpMethod.Post, "api/payment-intents")
                {
                    Content = JsonContent.Create(new CreateIntent(claim.Amount, "EUR", bookingId.ToString("D"), returnUrl),
                        options: BankClient.Json),
                };
                // The booking job ID is stable across worker leases and all ambiguous results.
                submit.Headers.Add("Idempotency-Key", claim.Id.ToString("D"));
                using var response = await client.SendAsync(submit, token);
                return await Read(response, bookingId, claim.Amount, null, token);
            }

            // After a bank ID is known, never create another intent for this booking.
            using var status = await client.GetAsync($"api/payment-intents/{id:D}", token);
            return await Read(status, bookingId, claim.Amount, id, token);
        }
        catch (Exception ex) when (!token.IsCancellationRequested &&
            ex is HttpRequestException or JsonException or NotSupportedException or IOException or OperationCanceledException)
        {
            return new("Unknown", known);
        }
    }

    private static async Task<BankOutcome> Read(HttpResponseMessage response, Guid bookingId, long amount, Guid? known, CancellationToken token)
    {
        if (!response.IsSuccessStatusCode) return new("Unknown", known);
        var intent = await response.Content.ReadFromJsonAsync<Intent>(BankClient.Json, token);
        if (intent is null || intent.Id == Guid.Empty || (known.HasValue && intent.Id != known.Value) ||
            intent.Amount != amount || intent.Currency != "EUR" || intent.BookingReference != bookingId)
            return new("Unknown", known);

        // Creating a bank intent does not authorize or capture any payment.
        return intent.Status is "AwaitingApproval" or "Pending" or "Settled" or "Rejected" or "Expired" or "Returned"
            ? new(intent.Status, intent.Id)
            : new("Unknown", intent.Id);
    }
}
