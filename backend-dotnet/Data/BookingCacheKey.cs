using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace BookingLab.Data;

internal static class BookingCacheKey
{
    internal static string? For(string action, string input, long utcDay)
    {
        if (action == "catalog") return "booking:v1:catalog";
        if (action is not ("search" or "search-index")) return null;
        try { return Search(input, utcDay,action); }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            return null;
        }
    }

    private static string? Search(string input, long utcDay,string action)
    {
        using var document = JsonDocument.Parse(input);
        var filters = new SortedDictionary<string, (byte Tag, string Value)>(StringComparer.Ordinal);
        foreach (var field in document.RootElement.EnumerateObject())
        {
            if (field.Name is "subject" or "paymentMode" or "requestId") continue;
            var kind = field.Name switch
            {
                "country" or "q" or "checkIn" or "checkOut" or "sort" or "propertyType" => 's',
                "cityId" or "guests" or "minPrice" or "maxPrice" or "minRating"
                  or "offset" or "limit" or "lat" or "lon" or "radiusKm" => 'n',
                _ => '\0'
            };
            if (kind == '\0') return null;
            if (field.Value.ValueKind == JsonValueKind.Null) continue;
            string value;
            if (kind == 's' && field.Value.ValueKind == JsonValueKind.String)
            {
                value = field.Value.GetString()!;
                if (value.Length > 100 || value.Any(c => c <= '\u001f' || c == '\u007f'))
                    return null;
            }
            else if (kind == 'n' && field.Value.ValueKind == JsonValueKind.Number)
            {
                value = field.Value.GetRawText();
                if (value.Length > 30 || value.IndexOfAny(['e','E']) >= 0)
                    return null;
            }
            else return null;
            if (!filters.TryAdd(field.Name, ((byte)kind, value))) return null;
        }
        if (!filters.ContainsKey("checkIn") || !filters.ContainsKey("checkOut") ||
            !filters.ContainsKey("guests"))
            return null;

        // Both adapters use this format. Exact decoded text and decimal lexemes are
        // length-framed so no two different SQL values can alias through separators.
        using var canonical = new MemoryStream();
        void Append(string text) => canonical.Write(Encoding.UTF8.GetBytes(text));
        Append(utcDay.ToString(CultureInfo.InvariantCulture));
        foreach (var (name, field) in filters)
        {
            Append("|" + name + "=");
            canonical.WriteByte(field.Tag);
            Append(Encoding.UTF8.GetByteCount(field.Value).ToString(CultureInfo.InvariantCulture) + ":" + field.Value);
        }
        return "booking:v1:" + action + ":" + Convert.ToHexStringLower(SHA256.HashData(canonical.GetBuffer().AsSpan(0, (int)canonical.Length)));
    }
}
