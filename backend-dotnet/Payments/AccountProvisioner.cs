using System.Net.Http.Json;
using System.Text.Json;
using BookingLab.Auth;
using BookingLab.Data;

namespace BookingLab.Payments;

internal sealed class AccountProvisioner(ProcedureGateway db, IHttpClientFactory clients, ILogger<AccountProvisioner> log)
    : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await Run(stoppingToken);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                log.LogWarning("Account provisioning deferred ({Failure}).", ex.GetType().Name);
            }
            await Task.Delay(TimeSpan.FromSeconds(1), stoppingToken);
        }
    }

    private async Task Run(CancellationToken cancellation)
    {
        var result = await db.Work("claimAccounts", "{}", cancellation);
        if (!result.Succeeded)
            throw new InvalidOperationException("Booking account claim was deferred by storage.");
        var claims = JsonSerializer.Deserialize<ProvisionClaim[]>(result.Body, BankClient.Json) ??
            throw new JsonException("Invalid account claim response.");
        if (claims.Length == 0) return;

        using var bank = clients.CreateClient(BankMachineTokens.Provision);
        await Parallel.ForEachAsync(claims, new ParallelOptions { MaxDegreeOfParallelism = 4, CancellationToken = cancellation },
            async (claim, ct) =>
            {
                try
                {
                    if (claim.Id == Guid.Empty || claim.LeaseId == Guid.Empty || string.IsNullOrWhiteSpace(claim.Name))
                        throw new InvalidOperationException("Invalid account claim.");
                    using var request = new HttpRequestMessage(HttpMethod.Post, "api/accounts")
                    {
                        Content = JsonContent.Create(new { name = claim.Name, startingAmount = 100_000, bank = "A" },
                            options: BankClient.Json),
                    };
                    request.Headers.Add("Idempotency-Key", claim.Id.ToString("D"));
                    using var response = await bank.SendAsync(request, ct);
                    response.EnsureSuccessStatusCode();
                    var account = await response.Content.ReadFromJsonAsync<ProvisionResponse>(BankClient.Json, ct);
                    if (account is not { AccountNumber: > 0 })
                        throw new JsonException("Invalid bank account response.");
                    var payload = JsonSerializer.Serialize(new
                    {
                        id = claim.Id, leaseId = claim.LeaseId, bankAccount = account.AccountNumber,
                    }, BankClient.Json);
                    var applied = await db.Work("applyAccount", payload, ct);
                    if (!applied.Succeeded)
                        throw new InvalidOperationException("Booking account was not saved.");
                }
                catch (Exception ex) when (!ct.IsCancellationRequested)
                {
                    // Lease expires; the same provisioning key recovers an ambiguous outcome.
                    log.LogWarning("Could not provision booking account; will retry ({Failure}).", ex.GetType().Name);
                }
            });
    }

    private sealed record ProvisionClaim(Guid Id, string? Name, Guid LeaseId);
    private sealed record ProvisionResponse(long AccountNumber);
}
