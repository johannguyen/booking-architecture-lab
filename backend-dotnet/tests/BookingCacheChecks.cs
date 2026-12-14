using BookingLab.Data;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

internal static class BookingCacheChecks
{
    internal static async Task Run()
    {
        const string input = """{"q":"Pispalä|=雪","lat":61.4980,"lon":23.7610,"checkOut":"2026-12-27","checkIn":"2026-12-24","guests":4,"country":"FI","radiusKm":20,"sort":"distance","offset":null,"subject":"first","requestId":"x","paymentMode":"hosted"}""";
        const string golden = "booking:v1:search:46df062cf2a89bdeffd5517baa109198395d2862ea9d92ea68ad95f9226c920f";
        Assert(BookingCacheKey.For("search", input, 20801) == golden, "key disagrees with Rust golden");
        Assert(BookingCacheKey.For("search", input.Replace("first","second").Replace("hosted","bundled"), 20801) == golden, "private data affects shared key");
        Assert(BookingCacheKey.For("search", input, 20802) != golden, "key not partitioned on UTC boundary");
        Assert(BookingCacheKey.For("search", input.Replace("61.4980", "\"61.4980\""), 20801) is null, "string radius must use SQL without cache");
        Assert(BookingCacheKey.For("search", input.Replace("country", "newFilter"), 20801) is null, "unknown field not bypassed");
        Assert(BookingCacheKey.For("quote", input, 20801) is null, "quotes must stay authoritative");

        var unreachable = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> {
            ["REDIS_URL"] = "redis://127.0.0.1:1/"
        }).Build();
        using var fallback = new BookingCache(unreachable, NullLogger<BookingCache>.Instance);
        var fallbackResult = await fallback.Read("catalog", "{}", _ =>
            Task.FromResult(new ProcedureResult(200, """{"rooms":[],"cities":[],"countries":[]}""")), CancellationToken.None);
        Assert(fallbackResult.Status == "BYPASS" && fallbackResult.Result.Status == 200, "Redis outage must fail open");

        if (Environment.GetEnvironmentVariable("REDIS_URL") is not { Length: > 0 } url) return;
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> {
            ["REDIS_URL"] = url,
        }).Build();
        using var cache = new BookingCache(config, NullLogger<BookingCache>.Instance);
        const string body = """{ "rooms": [{"id":321}] }""";
        var unique = """{"checkIn":"2026-12-24","checkOut":"2026-12-27","guests":2,"q":"DOTNET_RANDOM"}"""
            .Replace("DOTNET_RANDOM", Guid.NewGuid().ToString("N"));
        var loads = 0;
        Task<ProcedureResult> Load(CancellationToken token)
        {
            Interlocked.Increment(ref loads);
            return Task.FromResult(new ProcedureResult(200, body));
        }
        var first = await cache.Read("search", unique, Load, CancellationToken.None);
        var second = await cache.Read("search", unique, Load, CancellationToken.None);
        Assert(first.Status is "MISS" && second.Status is "HIT" && loads == 1 && body == second.Result.Body, "real Redis round trip");
        Assert((await cache.Read("quote", unique, Load, CancellationToken.None)).Status is "BYPASS" && loads == 2, "quotes never Redis hits");

        var errorInput = unique.Replace("\"guests\":2", "\"guests\":0");
        var errors = 0;
        Task<ProcedureResult> Reject(CancellationToken token)
        {
            Interlocked.Increment(ref errors);
            return Task.FromResult(new ProcedureResult(400, """{"error":"Choose a guest count."}"""));
        }
        await cache.Read("search", errorInput, Reject, CancellationToken.None);
        await cache.Read("search", errorInput, Reject, CancellationToken.None);
        Assert(errors == 2, "SQL validation errors must not be cached");

        if (Environment.GetEnvironmentVariable("BOOKING_CACHE_CROSS_FIXTURE") is { Length: > 0 } shared)
            Assert((await cache.Read("search", shared, Load, CancellationToken.None)).Status == "MISS", "fixture must prime Redis for Rust");
    }

    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }
}
