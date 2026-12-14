using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BookingLab.Data;

namespace BookingLab.Search;

internal static class SearchRegistration
{
    public static void AddDestinationSuggestions(IServiceCollection services, bool worker)
    {
        services.AddSingleton<OpenSearchSuggestions>();
        services.AddHttpClient("booking-opensearch", client => client.Timeout = TimeSpan.FromSeconds(8))
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false, UseProxy = false });
        if (worker)
        {
            services.AddHostedService<DestinationIndexWorker>();
            services.AddHostedService<ListingIndexWorker>();
        }
    }
}

internal sealed class OpenSearchSuggestions(IConfiguration config, IHttpClientFactory clients)
{
    internal readonly Uri? Endpoint =
        Uri.TryCreate(config["OPENSEARCH_URL"]?.TrimEnd('/') + "/", UriKind.Absolute, out var uri)
        && uri.Scheme is "http" or "https" && uri.Host.Length > 0 && uri.AbsolutePath == "/"
        && uri.UserInfo.Length == 0 && uri.Query.Length == 0 && uri.Fragment.Length == 0
            ? uri : null;

    internal HttpClient Client() => clients.CreateClient("booking-opensearch");

    internal async Task<Suggestion[]?> Search(string query, CancellationToken token)
    {
        if (Endpoint is null) return null;
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(token);
        budget.CancelAfter(TimeSpan.FromMilliseconds(500));
        try
        {
            using var client = Client();
            using var result = await client.PostAsJsonAsync(new Uri(Endpoint, DestinationCatalog.Alias + "/_search"),
                new {
                    size = DestinationCatalog.Limit,
                    _source = new[] { "display" },
                    track_total_hits = false,
                    query = new {
                        match_bool_prefix = new { searchText = new { query, @operator = "and" } }
                    },
                    sort = new object[] { "_score", "kind", "labelSort", "stableId" }
                }, budget.Token);
            if (!result.IsSuccessStatusCode) return null;
            using var json = await JsonDocument.ParseAsync(await result.Content.ReadAsStreamAsync(budget.Token),
                cancellationToken: budget.Token);
            return json.RootElement.GetProperty("hits").GetProperty("hits").EnumerateArray()
                .Select(x => x.GetProperty("_source").GetProperty("display").Deserialize<Suggestion>(DestinationCatalog.Json))
                .OfType<Suggestion>().Where(item => item.Kind is "city" or "listing")
                .Take(DestinationCatalog.Limit).ToArray();
        }
        catch (Exception ex) when (!token.IsCancellationRequested &&
            ex is HttpRequestException or TaskCanceledException or JsonException or KeyNotFoundException or InvalidOperationException)
        {
            return null;
        }
    }
}

internal sealed class DestinationIndexWorker(
    ProcedureGateway database, OpenSearchSuggestions search, ILogger<DestinationIndexWorker> log) : BackgroundService
{
    private const string Prefix = "booking-autocomplete-v1-";

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (search.Endpoint is null) return;
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(20));
        do
        {
            try { await Refresh(stoppingToken); }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                log.LogWarning("Destination index refresh unavailable ({ErrorType}); will retry.", ex.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    private async Task Refresh(CancellationToken token)
    {
        var result = await database.Work("searchCatalog", "{}", token);
        if (!result.Succeeded) throw new InvalidOperationException("Public catalog snapshot unavailable.");
        var documents = DestinationCatalog.Parse(result.Body);
        if (documents.Count == 0) throw new InvalidOperationException("Cannot replace autocomplete with an empty catalog.");
        var digest = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(documents,DestinationCatalog.Json)));
        var index = Prefix + digest.ToLowerInvariant()[..20];
        var endpoint = search.Endpoint!;
        using var client = search.Client();

        using var aliases = await client.GetAsync(new Uri(endpoint,"_alias/" + DestinationCatalog.Alias),token);
        var previous = Array.Empty<string>();
        if (aliases.StatusCode != HttpStatusCode.NotFound)
        {
            aliases.EnsureSuccessStatusCode();
            using var payload = await JsonDocument.ParseAsync(await aliases.Content.ReadAsStreamAsync(token),cancellationToken:token);
            previous = payload.RootElement.EnumerateObject().Select(x=>x.Name).ToArray();
            if (previous.Any(name => !System.Text.RegularExpressions.Regex.IsMatch(name, @"\Abooking-autocomplete-v[0-9]+-[0-9a-f]{20}\z")))
                throw new InvalidOperationException("Refusing to replace an unmanaged OpenSearch alias.");
            if (previous.Length==1 && previous[0]==index) return;
        }

        // Recreate safely if a previous attempt left a partially ingested, unaliased snapshot.
        using var created = await client.PutAsJsonAsync(new Uri(endpoint,index),new
        {
            settings = new {number_of_shards=1,number_of_replicas=0},
            mappings = new {dynamic="strict",properties=new {
                display=new {type="object",enabled=false},
                searchText=new {type="text"},
                kind=new {type="keyword"},labelSort=new {type="keyword"},stableId=new {type="keyword"}
            }}
        },token);
        if (!created.IsSuccessStatusCode)
        {
            using var existing = await JsonDocument.ParseAsync(await created.Content.ReadAsStreamAsync(token),cancellationToken:token);
            if (!existing.RootElement.TryGetProperty("error",out var error) ||
                !error.TryGetProperty("type",out var type) || type.GetString()!="resource_already_exists_exception")
                created.EnsureSuccessStatusCode();
        }

        var batch = new StringBuilder();
        foreach (var (id,document) in documents)
        {
            batch.Append(JsonSerializer.Serialize(new { index=new { _id=id } })).Append('\n');
            batch.Append(JsonSerializer.Serialize(new {
                document.Display,document.SearchText,kind=document.Display.Kind,
                labelSort=document.Display.Label.ToLowerInvariant(),stableId=id
            },DestinationCatalog.Json)).Append('\n');
        }
        using var bulk = await client.PostAsync(new Uri(endpoint,index+"/_bulk?refresh=wait_for"),
            new StringContent(batch.ToString(),Encoding.UTF8,"application/x-ndjson"),token);
        bulk.EnsureSuccessStatusCode();
        using var bulkJson = await JsonDocument.ParseAsync(await bulk.Content.ReadAsStreamAsync(token),cancellationToken:token);
        if (bulkJson.RootElement.GetProperty("errors").GetBoolean())
            throw new InvalidOperationException("Autocomplete snapshot did not fully index.");

        var changes=previous.Where(name=>name!=index)
            .Select(name=>(object)new { remove=new {index=name,alias=DestinationCatalog.Alias} }).ToList();
        changes.Add(new { add=new {index,alias=DestinationCatalog.Alias} });
        using var swapped = await client.PostAsJsonAsync(new Uri(endpoint,"_aliases"),new { actions=changes },token);
        swapped.EnsureSuccessStatusCode();
        using var swapJson = await JsonDocument.ParseAsync(await swapped.Content.ReadAsStreamAsync(token),cancellationToken:token);
        if (!swapJson.RootElement.GetProperty("acknowledged").GetBoolean())
            throw new InvalidOperationException("Autocomplete alias not acknowledged.");
        foreach (var old in previous.Where(name=>name!=index))
        {
            using var removed=await client.DeleteAsync(new Uri(endpoint,old),token);
            if (!removed.IsSuccessStatusCode && removed.StatusCode!=HttpStatusCode.NotFound)
                log.LogWarning("An old destination index could not be removed.");
        }
        log.LogInformation("Published {Count} public destination suggestions.", documents.Count);
    }
}
