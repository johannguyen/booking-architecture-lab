using System.Text.Json;

namespace BookingLab.Search;

internal sealed record Suggestion(string Kind, string Label, int CityId, string Country, string Query);
internal sealed record Document(Suggestion Display, string SearchText);
internal sealed record CatalogCountry(string Code, string Name);
internal sealed record CatalogCity(int Id, string Name, string CountryCode);
internal sealed record CatalogRoom(int Id, string Name, int CityId);
internal sealed record Catalog(CatalogCountry[]? Countries, CatalogCity[]? Cities, CatalogRoom[]? Rooms);

internal static class DestinationCatalog
{
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    internal const int Limit = 8;
    internal const string Alias = "booking-autocomplete";

    internal static SortedDictionary<string, Document> Parse(string body)
    {
        var catalog = JsonSerializer.Deserialize<Catalog>(body, Json) ?? throw new JsonException();
        var countries = (catalog.Countries ?? []).ToDictionary(x => x.Code, x => x.Name);
        var cities = (catalog.Cities ?? []).ToDictionary(x => x.Id);
        var documents = new SortedDictionary<string, Document>(StringComparer.Ordinal);
        foreach (var city in cities.Values)
        {
            documents.Add("city:" + city.Id, Make("city", city.Name, city));
        }
        foreach (var room in catalog.Rooms ?? [])
        {
            if (cities.TryGetValue(room.CityId, out var city))
                documents.Add("listing:" + room.Id, Make("listing", room.Name, city));
        }
        return documents;

        Document Make(string kind, string label, CatalogCity city) => new(
            new(kind, label, city.Id, city.CountryCode, label),
            $"{label} {city.Name} {city.CountryCode} {countries.GetValueOrDefault(city.CountryCode)}");
    }

    internal static Suggestion[] Suggest(string body, string query)
    {
        var terms = Words(query);
        if (terms.Length == 0) return [];
        return Parse(body).Values
            .Where(item =>
            {
                var words = Words(item.SearchText);
                return terms[..^1].All(term => words.Contains(term,StringComparer.Ordinal))
                    && words.Any(word => word.StartsWith(terms[^1],StringComparison.Ordinal));
            })
            .OrderByDescending(item => item.Display.Label.StartsWith(query, StringComparison.OrdinalIgnoreCase))
            .ThenBy(item => item.Display.Kind, StringComparer.Ordinal)
            .ThenBy(item => item.Display.Label, StringComparer.OrdinalIgnoreCase)
            .ThenBy(item => item.Display.CityId)
            .Select(item => item.Display).Distinct().Take(Limit).ToArray();
    }

    private static string[] Words(string value) =>
        System.Text.RegularExpressions.Regex.Split(value.ToLowerInvariant(), @"[^\p{L}\p{Nd}]+")
            .Where(word => word.Length > 0).ToArray();
}
