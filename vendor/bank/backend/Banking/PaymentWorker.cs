internal sealed class PaymentWorker(BankStore store, IHttpClientFactory http, ILogger<PaymentWorker> log)
    : BackgroundService
{
    private const int Parallelism = 12;

    protected override Task ExecuteAsync(CancellationToken ct) =>
        Task.WhenAll(RunLoop(Reconcile, "reconciliation", ct), RunLoop(Restore, "deadline restoration", ct));

    private async Task RunLoop(Func<CancellationToken,Task> run, string name, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try { await run(ct); }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogWarning(ex, "Payment worker {Loop} tick failed; will retry.", name);
            }
            await Task.Delay(TimeSpan.FromMilliseconds(250), ct);
        }
    }

    private async Task Restore(CancellationToken ct)
    {
        var ids = await store.Expired(ct);
        await Parallel.ForEachAsync(ids, new ParallelOptions { MaxDegreeOfParallelism = Parallelism, CancellationToken = ct },
            async (id, token) => { await store.RestoreExpired(id, token); });
    }

    private async Task Reconcile(CancellationToken ct)
    {
        var lease = Guid.NewGuid();
        var ids = await store.LeaseChecks(lease, Parallelism, ct);
        if (ids.Count == 0) return;
        using var rail = new RailClient(http.CreateClient(nameof(RailClient)));
        await Parallel.ForEachAsync(ids, new ParallelOptions { MaxDegreeOfParallelism = Parallelism, CancellationToken = ct },
            async (id, token) =>
            {
                var failed = false;
                try
                {
                    if (await store.Find(id, token) is not { } transfer) return;
                    if (transfer.State is "Returned" or "Rejected") return;
                    var report = await rail.Status(id, token);
                    // Reuse the same reference. Only this simulated provider guarantees deduplication.
                    if (report is null && transfer.State == "Pending" && await store.MarkAttempt(id, lease, token))
                        report = await rail.Send(transfer, token);
                    if (report is not null && report.State != "Pending" && report.State != transfer.State)
                        await store.Apply(report, token);
                }
                catch (Exception ex) when (!token.IsCancellationRequested)
                {
                    failed = true;
                    log.LogWarning(ex, "Could not reconcile transfer {TransferId}; will retry.", id);
                }
                finally
                {
                    if (!token.IsCancellationRequested) await store.FinishCheck(id, lease, failed, token);
                    // On shutdown the lease expires naturally. Old owners cannot overwrite newer leases.
                }
            });
    }
}
