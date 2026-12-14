using System.Net.Http.Json;
using System.Text.Json;

namespace BookingLab.Payments;

internal sealed class HostedBankClient(HttpClient client)
{
    private sealed record Intent(Guid Id, long Amount, string? Currency, string? Status, Guid BookingReference);

    internal async Task<BankOutcome> Reconcile(PaymentClaim claim, CancellationToken token)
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
                    Content = JsonContent.Create(new
                    {
                        amount = claim.Amount,
                        currency = "EUR",
                        bookingReference = bookingId.ToString("D"),
                    }, options: BankClient.Json),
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
