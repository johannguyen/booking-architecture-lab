using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace BookingLab.Search;

public sealed class ListingSearch(IConfiguration configuration, IHttpClientFactory clients)
{
    internal const int CandidateLimit = 1024;
    private static readonly TimeSpan IndexBudget = TimeSpan.FromMilliseconds(500);
    private long retryAfter;
    private readonly Uri? endpoint = ParseEndpoint(configuration);
    public bool Enabled => endpoint is not null;

    private static Uri? ParseEndpoint(IConfiguration configuration)
    {
        if (string.Equals(configuration["BOOKING_LISTING_SEARCH"], "false", StringComparison.OrdinalIgnoreCase))
            return null;
        return Uri.TryCreate(configuration["OPENSEARCH_URL"]?.TrimEnd('/') + "/", UriKind.Absolute, out var u)
            && u.Scheme is "http" or "https" && u.Host.Length > 0 && u.AbsolutePath == "/"
            && u.UserInfo.Length == 0 && u.Query.Length == 0 && u.Fragment.Length == 0 ? u : null;
    }

    private static int? Number(JsonObject input, string name) =>
        input[name] is JsonValue node && node.TryGetValue<int>(out var value) ? value : null;
    private static double? Decimal(JsonObject input, string name) =>
        input[name] is JsonValue node && node.TryGetValue<double>(out var value) && double.IsFinite(value) ? value : null;
    private static string? Text(JsonObject input, string name) =>
        input[name] is JsonValue node && node.TryGetValue<string>(out var value) ? value : null;

    internal static JsonObject? Query(JsonObject input, bool wide = false)
    {
        var offset = Number(input, "offset") ?? 0;
        var limit = Number(input, "limit") ?? 100;
        var guests = Number(input, "guests");
        if (offset < 0 || limit is < 1 or > 100 || offset > CandidateLimit - limit ||
            guests is null or < 1 or > 12) return null;
        var inputSort = Text(input, "sort") ?? "price";
        if (inputSort is not ("price" or "rating" or "distance" or "relevance")) return null;

        var filters = new JsonArray(new JsonObject { ["range"] = new JsonObject {
            ["capacity"] = new JsonObject { ["gte"] = guests.Value }
        } });
        void Term(string name, JsonNode value) =>
            filters.Add(new JsonObject { ["term"] = new JsonObject { [name] = value } });

        var country = Text(input, "country")?.Trim().ToUpperInvariant();
        if (country is not null && country.Length == 2 && country.All(c => c is >= 'A' and <= 'Z')) Term("country", JsonValue.Create(country)!);
        if (Number(input, "cityId") is int city && city > 0) Term("cityId", JsonValue.Create(city)!);
        if (Text(input, "propertyType") is string kind && kind is ("hotel" or "apartment")) Term("propertyType", JsonValue.Create(kind)!);
        var lat = Decimal(input, "lat");
        var lon = Decimal(input, "lon");
        var radius = Decimal(input, "radiusKm");
        JsonObject? location = lat is >= -90 and <= 90 && lon is >= -180 and <= 180
            ? new JsonObject { ["lat"] = lat.Value, ["lon"] = lon.Value } : null;
        if (inputSort == "distance" && location is null) return null;
        if (location is not null && radius is >= .1 and <= 500)
            filters.Add(new JsonObject { ["geo_distance"] = new JsonObject {
                ["distance"] = radius.Value.ToString(System.Globalization.CultureInfo.InvariantCulture) + "km",
                ["location"] = location.DeepClone()
            } });

        var search = new JsonObject { ["filter"] = filters };
        var q = Text(input, "q")?.Trim();
        if (!string.IsNullOrEmpty(q) && q.Length <= 100)
            search["must"] = new JsonArray(new JsonObject { ["multi_match"] = new JsonObject {
                ["query"] = q, ["fields"] = new JsonArray("name^3", "city^2", "countryName"),
                ["type"] = "bool_prefix", ["operator"] = "and"
            } });

        var sort = new JsonArray();
        if (inputSort == "rating") sort.Add(new JsonObject { ["rating"] = new JsonObject { ["order"] = "desc", ["missing"] = "_last" } });
        if (inputSort == "relevance" && search.ContainsKey("must")) sort.Add(new JsonObject { ["_score"] = "desc" });
        if (inputSort == "distance") sort.Add(new JsonObject { ["_geo_distance"] = new JsonObject {
            ["location"] = location, ["order"] = "asc", ["unit"] = "km", ["ignore_unmapped"] = true
        } });
        sort.Add(new JsonObject { ["basePrice"] = "asc" });
        sort.Add(new JsonObject { ["id"] = "asc" });
        return new JsonObject {
            ["size"] = wide ? CandidateLimit : Math.Min(CandidateLimit, Math.Max(192, (offset + limit + 1) * 4)), ["_source"] = false, ["track_total_hits"] = false, ["sort"] = sort,
            ["query"] = new JsonObject { ["bool"] = search }
        };
    }

    public async Task<string?> Restrict(string input, CancellationToken token, bool wide = false)
    {
        if (endpoint is null || Environment.TickCount64 < Interlocked.Read(ref retryAfter)) return null;
        var payload = JsonNode.Parse(input)?.AsObject();
        if (payload is null || Query(payload, wide) is not { } query) return null;
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(token);
        budget.CancelAfter(IndexBudget);
        try
        {
            var client = clients.CreateClient("booking-opensearch");
            using var response = await client.PostAsJsonAsync(new Uri(endpoint,"booking-listings/_search?request_cache=true&filter_path=timed_out,_shards.failed,hits.hits._id"),query,budget.Token);
            response.EnsureSuccessStatusCode();
            using var document = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(budget.Token),cancellationToken:budget.Token);
            var results = document.RootElement;
            if (results.TryGetProperty("timed_out",out var timeout) && timeout.GetBoolean()) return null;
            if (results.TryGetProperty("_shards",out var shards) && shards.GetProperty("failed").GetInt32()>0) return null;
            var ids = new JsonArray();
            foreach (var hit in results.GetProperty("hits").GetProperty("hits").EnumerateArray())
            {
                if (!int.TryParse(hit.GetProperty("_id").GetString(),System.Globalization.NumberStyles.None,
                    System.Globalization.CultureInfo.InvariantCulture,out var id) || id<=0 || ids.Count>=CandidateLimit)
                    return null;
                ids.Add(id);
            }
            if (ids.Count == 0) return null;
            payload["_listingIds"] = ids;
            return payload.ToJsonString();
        }
        catch (Exception ex) when (!token.IsCancellationRequested &&
            ex is HttpRequestException or OperationCanceledException or JsonException or KeyNotFoundException or InvalidOperationException)
        {
            if (ex is not OperationCanceledException)
                Interlocked.Exchange(ref retryAfter, Environment.TickCount64 + 2500);
            return null;
        }
    }

    internal static bool ShouldWiden(string requested, string response)
    {
        using var input = JsonDocument.Parse(requested);
        using var output = JsonDocument.Parse(response);
        var root = input.RootElement;
        var offset = root.TryGetProperty("offset", out var skip) && skip.ValueKind == JsonValueKind.Number &&
            skip.TryGetInt32(out var o) ? o : 0;
        var limit = root.TryGetProperty("limit", out var page) && page.ValueKind == JsonValueKind.Number &&
            page.TryGetInt32(out var l) ? l : 100;
        var small = Math.Min(CandidateLimit, Math.Max(192, (offset + limit + 1) * 4));
        return small < CandidateLimit && root.GetProperty("_listingIds").GetArrayLength() == small
            && output.RootElement.GetProperty("rooms").GetArrayLength() < limit;
    }

    public static bool NeedsSqlFallback(string original, string result)
    {
        using var payload=JsonDocument.Parse(original);
        if (payload.RootElement.TryGetProperty("offset",out var offset) && offset.ValueKind==JsonValueKind.Number && offset.TryGetInt32(out var n) && n>0) return false;
        using var response=JsonDocument.Parse(result);
        return response.RootElement.GetProperty("rooms").GetArrayLength()==0;
    }
}
