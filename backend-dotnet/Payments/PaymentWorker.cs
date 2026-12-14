using System.Text.Json;
using BookingLab.Auth;
using BookingLab.Data;

namespace BookingLab.Payments;

public sealed class PaymentWorker(ProcedureGateway db, IHttpClientFactory clients, IConfiguration config, ILogger<PaymentWorker> log)
    : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken) => Task.WhenAll(
        RunLoop(Reconcile, "reconciliation", TimeSpan.FromMilliseconds(400), stoppingToken),
        RunLoop(Tick, "recovery", TimeSpan.FromSeconds(1), stoppingToken));

    private async Task RunLoop(Func<CancellationToken, Task> work, string label, TimeSpan pause, CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            try
            {
                await work(token);
            }
            catch (Exception ex) when (!token.IsCancellationRequested)
            {
                log.LogWarning("Booking payment worker {Loop} will retry ({Failure}).", label, ex.GetType().Name);
            }
            await Task.Delay(pause, token);
        }
    }

    private async Task Tick(CancellationToken cancellation)
    {
        var result = await db.Work("tick", "{}", cancellation);
        if (!result.Succeeded)
            throw new InvalidOperationException("Booking recovery was deferred by storage.");
    }

    private async Task Reconcile(CancellationToken cancellation)
    {
        var result = await db.Work("claim", "{}", cancellation);
        if (!result.Succeeded)
            throw new InvalidOperationException("Booking payment claim was deferred by storage.");
        var claims = JsonSerializer.Deserialize<PaymentClaim[]>(result.Body, BankClient.Json) ??
            throw new JsonException("Invalid worker claim response.");
        if (claims.Length == 0) return;
        await Parallel.ForEachAsync(claims, new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = cancellation },
            async (claim, ct) =>
            {
                try
                {
                    var checkout = claim.Operation is "checkout" or "hostrefund" or "hostpayout";
                    using var http = clients.CreateClient(checkout ? BankMachineTokens.Checkout : BankMachineTokens.Payment);
                    var outcome = checkout
                        ? await new HostedBankClient(http, claim.Operation == "checkout" ? HostedBankConnection.ReturnUrl(config) : null).Reconcile(claim, ct)
                        : await new BankClient(http).Reconcile(claim, ct);
                    var payload = JsonSerializer.Serialize(new
                    {
                        id = claim.Id, state = outcome.State, bankTransferId = outcome.BankTransferId, leaseId = claim.LeaseId,
                        bankDispositionId = outcome.BankDispositionId, bankDispositionTransferId = outcome.BankDispositionTransferId,
                    }, BankClient.Json);
                    var applied = await db.Work("apply", payload, ct);
                    if (!applied.Succeeded)
                        throw new InvalidOperationException("Payment result was deferred by storage.");
                }
                catch (Exception ex) when (!ct.IsCancellationRequested)
                {
                    log.LogWarning("Could not reconcile booking payment; lease will expire ({Failure}).", ex.GetType().Name);
                }
            });
    }
}
