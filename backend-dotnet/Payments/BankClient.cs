using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace BookingLab.Payments;

public sealed record PaymentClaim(
    Guid Id, long Amount, long FromAccount, long ToAccount, string? Mode,
    string? Operation, Guid? BankTransferId, Guid? LeaseId, Guid? ReservationId = null, Guid? BankDispositionId = null);

public sealed record BankOutcome(string State, Guid? BankTransferId, Guid? BankDispositionId = null, Guid? BankDispositionTransferId = null);

public sealed class BankClient(HttpClient client)
{
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.Strict,
    };

    private sealed record Submitted(Guid Id);
    private sealed record TransferState(Guid Id, string? State);
    private static BankOutcome Unknown(Guid? id) => new("Unknown", id);

    public async Task<BankOutcome> Reconcile(PaymentClaim claim, CancellationToken cancellation)
    {
        var bankId = claim.BankTransferId;
        if (claim.Id == Guid.Empty) return Unknown(bankId);
        try
        {
            if (claim.Operation == "refund")
                return bankId is { } refund ? await Refund(claim.Id, refund, cancellation) : Unknown(null);
            if (claim.Operation is not ("pay" or "payout" or "compensate")) return Unknown(bankId);
            if (bankId is not { })
            {
                if (claim.Amount <= 0 || claim.FromAccount <= 0 || claim.ToAccount <= 0 ||
                    claim.FromAccount == claim.ToAccount)
                    return Unknown(null);
                using var submit = new HttpRequestMessage(HttpMethod.Post, "api/transfers")
                {
                    Content = JsonContent.Create(new {
                        amount = claim.Amount, fromAccount = claim.FromAccount, toAccount = claim.ToAccount,
                        mode = claim.Mode ?? "normal",
                    }, options: Json),
                };
                // A lost response must retry the exact same immutable submission key.
                submit.Headers.Add("Idempotency-Key", claim.Id.ToString("D"));
                using var response = await client.SendAsync(submit, cancellation);
                if (response.StatusCode == HttpStatusCode.Conflict)
                    return new("Rejected", null);
                if (!response.IsSuccessStatusCode) return Unknown(null);
                var accepted = await response.Content.ReadFromJsonAsync<Submitted>(Json, cancellation);
                if (accepted is null || accepted.Id == Guid.Empty) return Unknown(null);
                bankId = accepted.Id;
            }
            var state = await Status(bankId.Value, cancellation);
            if (claim.Operation != "compensate") return state;
            return state.State switch
            {
                "Settled" => new("Returned", state.BankTransferId),
                // A reversed compensation did not reach the guest.
                "Returned" => Unknown(state.BankTransferId),
                _ => state,
            };
        }
        catch (Exception ex) when (!cancellation.IsCancellationRequested &&
            ex is HttpRequestException or JsonException or NotSupportedException or IOException or OperationCanceledException)
        {
            return Unknown(bankId);
        }
    }

    private async Task<BankOutcome> Status(Guid id, CancellationToken cancellation)
    {
        using var response = await client.GetAsync($"api/transfers/{id:D}", cancellation);
        if (!response.IsSuccessStatusCode) return Unknown(id);
        var transfer = await response.Content.ReadFromJsonAsync<TransferState>(Json, cancellation);
        if (transfer is null || transfer.Id != id) return Unknown(id);
        return transfer.State is "Settled" or "Pending" or "Rejected" or "Returned"
            ? new(transfer.State, id) : Unknown(id);
    }

    private async Task<BankOutcome> Refund(Guid request, Guid id, CancellationToken cancellation)
    {
        // Returns may have succeeded before a response was lost. Reconcile first.
        var existing = await Status(id, cancellation);
        if (existing.State == "Returned") return existing;
        if (existing.State != "Settled") return Unknown(id);
        using var message = new HttpRequestMessage(HttpMethod.Post, $"api/transfers/{id:D}/return");
        message.Headers.Add("Idempotency-Key", request.ToString("D"));
        using var response = await client.SendAsync(message, cancellation);
        if (!response.IsSuccessStatusCode) return Unknown(id);
        var returned = await response.Content.ReadFromJsonAsync<TransferState>(Json, cancellation);
        return returned is { State: "Returned" } && returned.Id == id
            ? new("Returned", id) : Unknown(id);
    }
}
