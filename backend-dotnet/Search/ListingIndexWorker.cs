using System.Data;
using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;

namespace BookingLab.Search;

// Only public listing data is replicated. Use stable IDs so crash replay is idempotent.
internal sealed class ListingIndexWorker(
    IConfiguration config, OpenSearchSuggestions search, ILogger<ListingIndexWorker> log) : BackgroundService
{
    internal const string Alias = "booking-listings";
    private const string Prefix = Alias + "-v2-";
    private const string Control = Alias + "-control-v1";
    private const int PageSize = 1000;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
    };

    private sealed record Watermark(Guid SourceId, long Version, long Minimum, int MaxId);
    private sealed record Checkpoint(Guid SourceId, string Index, string Phase, long Since, long? Through,
        int Cursor, int MaxId);
    private sealed record Point(double Lat, double Lon);
    private sealed record Listing(int Id, int CityId, string Country, string PropertyType, string Name, string City,
        string CountryName, int Capacity, int BasePrice, double? Rating, Point? Location);
    private sealed record Change(int Id, Listing? Document);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (search.Endpoint is null) return;
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15));
        do
        {
            try { await Publish(stoppingToken); }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                log.LogWarning("Listing index refresh unavailable ({ErrorType}); will retry.", ex.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    private Uri Url(string path) => new(search.Endpoint!, path);

    private async Task Publish(CancellationToken token)
    {
        using var http = search.Client();
        // SQL volume is still usable in the default profile, which has no OpenSearch container.
        using (var probe = await http.GetAsync(Url(""), token)) probe.EnsureSuccessStatusCode();
        var connection = new SqlConnectionStringBuilder(config.GetConnectionString("Booking")
            ?? throw new InvalidOperationException("Booking connection string is required.")) { Pooling = false };
        // One resumable writer across Booking workers. The non-pooled session releases the lease when closed.
        await using var db = new SqlConnection(connection.ConnectionString);
        await db.OpenAsync(token);
        await using (var lease = db.CreateCommand())
        {
            lease.CommandText = """
                DECLARE @out int;
                EXEC @out = sys.sp_getapplock @Resource='booking.listings.publisher',
                    @LockMode='Exclusive', @LockOwner='Session', @LockTimeout=0;
                SELECT @out;
                """;
            if ((int)(await lease.ExecuteScalarAsync(token) ?? -1) < 0) return;
        }

        var watermark = await GetWatermark(db, token);
        await EnsureControl(http, token);
        var previous = await ReadCheckpoint(http, token);
        var state = previous;
        if (state is null || state.SourceId != watermark.SourceId || !state.Index.StartsWith(Prefix, StringComparison.Ordinal) || state.Since < watermark.Minimum ||
            state.Since > watermark.Version || !await Exists(http, state.Index, token))
        {
            var index = Prefix + Guid.NewGuid().ToString("N");
            await EnsureListings(http, index, token);
            state = new Checkpoint(watermark.SourceId, index, "snapshot", watermark.Version, null, 0, watermark.MaxId);
            await SaveCheckpoint(http, state, token);
            if (previous is not null && previous.Index != index)
            {
                var live = await AliasMembers(http, token);
                if (!live.Contains(previous.Index, StringComparer.Ordinal))
                    await DeleteManaged(http, previous.Index, token);
            }
        }

        if (state.Phase == "snapshot")
        {
            state = await ApplyPages(db, http, state, token);
            // Snapshot may have read some more recent rows. Replay tracked changes after its starting version.
            watermark = await GetWatermark(db, token);
            state = state with { Phase = "catchup", Cursor = 0, Through = watermark.Version };
            await SaveCheckpoint(http, state, token);
        }

        var staging = state.Phase == "catchup";
        if (!staging && state.Through is null && watermark.Version == state.Since)
        {
            if (!(await AliasMembers(http, token)).Contains(state.Index, StringComparer.Ordinal))
                await Activate(http, state.Index, token);
            return;
        }
        if (state.Through is null)
        {
            state = state with { Through = watermark.Version, Cursor = 0 };
            await SaveCheckpoint(http, state, token);
        }
        // Without bringing this guard into the backend, a stale tracked cursor could be interpreted as empty.
        if (state.Since < watermark.Minimum)
            throw new InvalidOperationException("Listing index change window expired.");
        if (state.Through > state.Since)
            state = await ApplyPages(db, http, state, token);
        if (staging)
            await Activate(http, state.Index, token);
        else
            await Refresh(http, state.Index, token);
        await SaveCheckpoint(http, state with
        {
            Since = state.Through!.Value, Through = null, Cursor = 0, Phase = "active"
        }, token);
    }

    private static async Task<Watermark> GetWatermark(SqlConnection db, CancellationToken token)
    {
        await using var command = db.CreateCommand();
        command.CommandType = CommandType.StoredProcedure;
        command.CommandText = "booking.ListingIndexWatermark";
        await using var result = await command.ExecuteReaderAsync(CommandBehavior.SingleRow, token);
        if (!await result.ReadAsync(token))
            throw new InvalidOperationException("Listing index SQL migration is not ready.");
        return new(result.GetGuid(0), result.GetInt64(1), result.GetInt64(2), result.GetInt32(3));
    }

    private static async Task<List<Change>> ReadPage(SqlConnection db, Checkpoint state, CancellationToken token)
    {
        await using var command = db.CreateCommand();
        command.CommandType = CommandType.StoredProcedure;
        command.CommandText = "booking.ListingIndexPage";
        command.CommandTimeout = 30;
        var snapshot = state.Phase == "snapshot";
        command.Parameters.Add("@after", SqlDbType.Int).Value = state.Cursor;
        command.Parameters.Add("@take", SqlDbType.Int).Value = PageSize;
        command.Parameters.Add("@since", SqlDbType.BigInt).Value = snapshot ? DBNull.Value : state.Since;
        command.Parameters.Add("@until", SqlDbType.BigInt).Value = snapshot ? DBNull.Value : state.Through!.Value;
        command.Parameters.Add("@maxId", SqlDbType.Int).Value = snapshot ? state.MaxId : DBNull.Value;

        var rows = new List<Change>();
        await using var result = await command.ExecuteReaderAsync(token);
        while (await result.ReadAsync(token))
        {
            var id = result.GetInt32(0);
            var document = result.IsDBNull(1) ? null : new Listing(id,
                result.GetInt32(1), result.GetString(2).Trim(), result.GetString(3), result.GetString(4),
                result.GetString(5), result.GetString(6), result.GetInt32(7), result.GetInt32(8),
                result.IsDBNull(9) ? null : result.GetDouble(9),
                result.IsDBNull(10) || result.IsDBNull(11) ? null : new Point(result.GetDouble(10), result.GetDouble(11)));
            rows.Add(new(id, document));
        }
        return rows;
    }

    private static async Task PrepareWindow(SqlConnection db, Checkpoint state, CancellationToken token)
    {
        await using (var setup = db.CreateCommand())
        {
            setup.CommandText = "CREATE TABLE #BookingListingPending(Id int NOT NULL PRIMARY KEY);";
            await setup.ExecuteNonQueryAsync(token);
        }
        await using var command = db.CreateCommand();
        command.CommandType = CommandType.StoredProcedure;
        command.CommandText = "booking.ListingIndexPrepareWindow";
        command.CommandTimeout = 120;
        command.Parameters.Add("@after", SqlDbType.Int).Value = state.Cursor;
        command.Parameters.Add("@since", SqlDbType.BigInt).Value = state.Since;
        command.Parameters.Add("@until", SqlDbType.BigInt).Value = state.Through!.Value;
        await command.ExecuteNonQueryAsync(token);
    }

    private async Task<Checkpoint> ApplyPages(SqlConnection db, HttpClient http, Checkpoint state, CancellationToken token)
    {
        if (state.Phase != "snapshot")
            await PrepareWindow(db, state, token);
        while (true)
        {
            var page = await ReadPage(db, state, token);
            if (page.Count == 0) return state;

            var body = new StringBuilder(page.Count * 270);
            foreach (var row in page)
            {
                var id = row.Id.ToString(CultureInfo.InvariantCulture);
                var operation = row.Document is null ? "delete" : "index";
                // Prefix and ID are generated internally; no user-supplied value can change the target index.
                body.Append(JsonSerializer.Serialize(new Dictionary<string, object> { [operation] = new { _id = id } }, Json))
                    .Append('\n');
                if (row.Document is not null)
                    body.Append(JsonSerializer.Serialize(row.Document, Json)).Append('\n');
            }
            using var batch = new StringContent(body.ToString(), Encoding.UTF8, "application/x-ndjson");
            using var response = await http.PostAsync(Url(state.Index + "/_bulk"), batch, token);
            response.EnsureSuccessStatusCode();
            using var result = await Parse(response, token);
            var rows = result.RootElement.GetProperty("items").EnumerateArray().ToArray();
            if (rows.Length != page.Count)
                throw new InvalidOperationException("Incomplete listing bulk acknowledgement.");
            for (var i = 0; i < rows.Length; i++)
            {
                var deletion = page[i].Document is null;
                var status = rows[i].GetProperty(deletion ? "delete" : "index").GetProperty("status").GetInt32();
                if (status is not (200 or 201) && !(deletion && status == 404))
                    throw new InvalidOperationException("Listing bulk page failed; it was not checkpointed.");
            }
            state = state with { Cursor = page[^1].Id };
            await SaveCheckpoint(http, state, token);
            if (page.Count < PageSize) return state;
        }
    }

    private async Task EnsureControl(HttpClient http, CancellationToken token)
    {
        if (await Exists(http, Control, token)) return;
        using var response = await http.PutAsJsonAsync(Url(Control), new
        {
            settings = new { number_of_shards = 1, number_of_replicas = 0 },
            mappings = new { enabled = false }
        }, token);
        response.EnsureSuccessStatusCode();
    }

    private async Task EnsureListings(HttpClient http, string index, CancellationToken token)
    {
        using var response = await http.PutAsJsonAsync(Url(index), new
        {
            settings = new { number_of_shards = Math.Clamp(config.GetValue<int?>("BOOKING_LISTING_SHARDS") ?? 2, 1, 16),
                number_of_replicas = 0, refresh_interval = "-1",
                sort = new { field = new[] { "basePrice", "id" }, order = new[] { "asc", "asc" } } },
            mappings = new
            {
                @dynamic = "strict",
                properties = new
                {
                    id = new { type = "integer" }, cityId = new { type = "integer" }, country = new { type = "keyword" },
                    propertyType = new { type = "keyword" }, name = new { type = "text" }, city = new { type = "text" },
                    countryName = new { type = "text" }, capacity = new { type = "integer" },
                    basePrice = new { type = "integer" }, rating = new { type = "double" },
                    location = new { type = "geo_point" }
                }
            }
        }, token);
        response.EnsureSuccessStatusCode();
    }

    private async Task<bool> Exists(HttpClient http, string index, CancellationToken token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Head, Url(index));
        using var response = await http.SendAsync(request, token);
        if (response.StatusCode == HttpStatusCode.NotFound) return false;
        response.EnsureSuccessStatusCode();
        return true;
    }

    private async Task<Checkpoint?> ReadCheckpoint(HttpClient http, CancellationToken token)
    {
        using var response = await http.GetAsync(Url(Control + "/_doc/publisher"), token);
        if (response.StatusCode == HttpStatusCode.NotFound) return null;
        response.EnsureSuccessStatusCode();
        using var json = await Parse(response, token);
        var state = json.RootElement.GetProperty("_source").Deserialize<Checkpoint>(Json)
            ?? throw new InvalidOperationException("Listing checkpoint is empty.");
        if (!Managed(state.Index) || state.Cursor < 0 || state.Since < 0 ||
            state.Phase is not ("snapshot" or "catchup" or "active") ||
            (state.Phase == "catchup" && state.Through is null))
            throw new InvalidOperationException("Refusing to use invalid listing index checkpoint.");
        return state;
    }

    private async Task SaveCheckpoint(HttpClient http, Checkpoint state, CancellationToken token)
    {
        // Realtime GET sees the checkpoint immediately; avoid extra per-batch index refreshes.
        using var response = await http.PutAsJsonAsync(Url(Control + "/_doc/publisher"), state, Json, token);
        response.EnsureSuccessStatusCode();
    }

    private static bool Managed(string name) =>
        Regex.IsMatch(name, @"\Abooking-listings-v[0-9]+-[0-9a-f]{32}\z", RegexOptions.CultureInvariant);

    private async Task<string[]> AliasMembers(HttpClient http, CancellationToken token)
    {
        using var response = await http.GetAsync(Url("_alias/" + Alias), token);
        if (response.StatusCode == HttpStatusCode.NotFound) return [];
        response.EnsureSuccessStatusCode();
        using var payload = await Parse(response, token);
        var names = payload.RootElement.EnumerateObject().Select(x => x.Name).ToArray();
        if (names.Any(name => !Managed(name))) throw new InvalidOperationException("Unmanaged listing alias; refusing to swap it.");
        return names;
    }

    private async Task Activate(HttpClient http, string index, CancellationToken token)
    {
        using (var interval = await http.PutAsJsonAsync(Url(index + "/_settings"), new { index = new { refresh_interval = "1s" } }, token))
            interval.EnsureSuccessStatusCode();
        await Refresh(http, index, token);
        var former = await AliasMembers(http, token);
        if (former.Length == 1 && former[0] == index) return;
        var changes = former.Where(name => name != index)
            .Select(name => (object)new { remove = new { index = name, alias = Alias } }).ToList();
        changes.Add(new { add = new { index, alias = Alias } });
        using var response = await http.PostAsJsonAsync(Url("_aliases"), new { actions = changes }, token);
        response.EnsureSuccessStatusCode();
        using var acknowledgement = await Parse(response, token);
        if (!acknowledgement.RootElement.GetProperty("acknowledged").GetBoolean())
            throw new InvalidOperationException("Listing index alias switch not acknowledged.");
        foreach (var old in former.Where(name => name != index))
            await DeleteManaged(http, old, token);
        log.LogInformation("Published the Booking listings index.");
    }

    private async Task Refresh(HttpClient http, string index, CancellationToken token)
    {
        using var response = await http.PostAsync(Url(index + "/_refresh"), null, token);
        response.EnsureSuccessStatusCode();
    }

    private async Task DeleteManaged(HttpClient http, string name, CancellationToken token)
    {
        if (!Managed(name)) throw new InvalidOperationException("Refusing to delete an unmanaged index.");
        using var response = await http.DeleteAsync(Url(name), token);
        if (!response.IsSuccessStatusCode && response.StatusCode != HttpStatusCode.NotFound)
            log.LogWarning("An old Booking listings index could not be removed.");
    }

    private static async Task<JsonDocument> Parse(HttpResponseMessage response, CancellationToken token) =>
        await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(token), cancellationToken: token);
}
