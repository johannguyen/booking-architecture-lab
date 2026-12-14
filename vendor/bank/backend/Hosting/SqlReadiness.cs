using Microsoft.Extensions.Diagnostics.HealthChecks;

internal sealed class SqlReadiness(SqlDatabase database) : IHealthCheck
{
    public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken ct = default)
    {
        await database.Use(c => SqlDatabase.Execute(c, null, "SELECT 1", ct), ct);
        return HealthCheckResult.Healthy();
    }
}
