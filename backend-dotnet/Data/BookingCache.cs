using System.Diagnostics;
using System.Text;
using System.Text.Json;
using StackExchange.Redis;

namespace BookingLab.Data;

public sealed class BookingCache : IDisposable
{
    private static readonly TimeSpan Budget = TimeSpan.FromMilliseconds(100);
    private static readonly TimeSpan CoalesceBudget = TimeSpan.FromMilliseconds(80);
    private const int MaxBodyBytes = 256 * 1024;
    private readonly SemaphoreSlim[] stripes = Enumerable.Range(0, 64).Select(_ => new SemaphoreSlim(1, 1)).ToArray();
    private readonly ConfigurationOptions? configuration;
    private readonly object connectLock = new();
    private Task<ConnectionMultiplexer>? connecting;
    private long nextConnectAt;

    public BookingCache(IConfiguration config, ILogger<BookingCache> log)
    {
        var url = config["REDIS_URL"];
        if (string.IsNullOrEmpty(url)) return;
        try { configuration = Parse(url); }
        catch (Exception ex) when (ex is ArgumentException or UriFormatException or OverflowException)
        {
            log.LogWarning("Redis cache disabled: REDIS_URL is invalid (expected redis:// or rediss://).");
        }
    }

    private static ConfigurationOptions Parse(string url)
    {
        var u = new Uri(url, UriKind.Absolute);
        if (u.Scheme is not ("redis" or "rediss") || string.IsNullOrEmpty(u.Host) ||
            !string.IsNullOrEmpty(u.Query) || !string.IsNullOrEmpty(u.Fragment))
            throw new UriFormatException();
        var result = new ConfigurationOptions
        {
            AbortOnConnectFail = false, ConnectRetry = 0, ConnectTimeout = 500,
            AsyncTimeout = 500, BacklogPolicy = BacklogPolicy.FailFast, Ssl = u.Scheme == "rediss",
        };
        result.EndPoints.Add(u.IdnHost, u.IsDefaultPort || u.Port < 0 ? 6379 : u.Port);
        if (u.AbsolutePath is not ("" or "/"))
        {
            if (!int.TryParse(u.AbsolutePath.AsSpan(1), out var db) || db < 0) throw new UriFormatException();
            result.DefaultDatabase = db;
        }
        if (u.UserInfo is { Length: > 0 } userInfo)
        {
            var sep = userInfo.IndexOf(':');
            if (sep < 0) throw new UriFormatException();
            if (sep > 0) result.User = Uri.UnescapeDataString(userInfo[..sep]);
            result.Password = Uri.UnescapeDataString(userInfo[(sep + 1)..]);
        }
        return result;
    }

    internal async Task<(ProcedureResult Result, string Status)> Read(string action, string input,
        Func<CancellationToken, Task<ProcedureResult>> load, CancellationToken ct)
    {
        if (configuration is null ||
            BookingCacheKey.For(action, input, DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 86_400) is not { } key)
            return (await load(ct), "BYPASS");

        var (reachable, hit) = await Get(action, key, ct);
        if (!reachable) return (await load(ct), "BYPASS");
        if (hit is not null) return (new ProcedureResult(200, hit), "HIT");

        // A fixed stripe set keeps memory bounded. Contention has a small deadline;
        // it must not block unrelated reads or leave the database inaccessible.
        var stripe = stripes[(uint)StringComparer.Ordinal.GetHashCode(key) % (uint)stripes.Length];
        if (!await stripe.WaitAsync(CoalesceBudget, ct)) return (await load(ct), "BYPASS");
        try
        {
            (reachable, hit) = await Get(action, key, ct);
            if (!reachable) return (await load(ct), "BYPASS");
            if (hit is not null) return (new ProcedureResult(200, hit), "HIT");

            var fresh = await load(ct);
            if (fresh.Status == 200 && Cacheable(action, fresh.Body))
            {
                var seconds = action == "catalog" ? Random.Shared.Next(55, 66) : Random.Shared.Next(4, 7);
                await TryRedis(async db =>
                {
                    await db.StringSetAsync(key, fresh.Body, TimeSpan.FromSeconds(seconds));
                    return true;
                }, ct);
            }
            return (fresh, "MISS");
        }
        finally { stripe.Release(); }
    }

    private async Task<(bool Reachable, string? Hit)> Get(string action, string key, CancellationToken ct)
    {
        var (reachable, value) = await TryRedis(db => db.StringGetAsync(key), ct);
        var body = reachable && value.HasValue ? (string?)value : null;
        return (reachable, body is not null && Cacheable(action, body) ? body : null);
    }

    private static bool Cacheable(string action, string body)
    {
        if (Encoding.UTF8.GetByteCount(body) > MaxBodyBytes) return false;
        try
        {
            using var json = JsonDocument.Parse(body);
            var payload = json.RootElement;
            return payload.ValueKind == JsonValueKind.Object && !payload.TryGetProperty("error", out _) &&
                payload.TryGetProperty("rooms", out var rooms) && rooms.ValueKind == JsonValueKind.Array &&
                (action != "catalog" || payload.TryGetProperty("countries", out var countries) &&
                    countries.ValueKind == JsonValueKind.Array && payload.TryGetProperty("cities", out var cities) &&
                    cities.ValueKind == JsonValueKind.Array);
        }
        catch (JsonException) { return false; }
    }

    private async Task<(bool Ok, T Value)> TryRedis<T>(Func<IDatabase, Task<T>> operation, CancellationToken ct)
    {
        try
        {
            var pending = BeginConnect();
            if (pending is null) return (false, default!);
            var started = Stopwatch.GetTimestamp();
            var connection = await pending.WaitAsync(Budget, ct);
            var remaining = Budget - Stopwatch.GetElapsedTime(started);
            if (!connection.IsConnected || remaining <= TimeSpan.Zero) return (false, default!);
            return (true, await operation(connection.GetDatabase()).WaitAsync(remaining, ct));
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && ex is RedisException or TimeoutException or ObjectDisposedException)
        {
            return (false, default!);
        }
    }

    private Task<ConnectionMultiplexer>? BeginConnect()
    {
        lock (connectLock)
        {
            if (connecting is { IsFaulted: false, IsCanceled: false }) return connecting;
            if (Environment.TickCount64 < nextConnectAt) return null;
            nextConnectAt = Environment.TickCount64 + 2_000;
            connecting = ConnectionMultiplexer.ConnectAsync(configuration!);
            // Requests may time out before the client handshake. Observe a later failure.
            _ = connecting.ContinueWith(task => _ = task.Exception, TaskContinuationOptions.OnlyOnFaulted);
            return connecting;
        }
    }

    public void Dispose()
    {
        lock (connectLock)
        {
            if (connecting is { } pending)
                _ = pending.ContinueWith(task => task.Result.Dispose(), TaskContinuationOptions.OnlyOnRanToCompletion);
        }
    }
}
