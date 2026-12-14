using System.Net;
using System.Net.Http.Json;

public sealed class RailClient(HttpClient http) : IDisposable
{
    public Task<RailReport?> Status(Guid id, CancellationToken ct) =>
        Call(HttpMethod.Get,$"/instructions/{id}",null,ct);

    public Task<RailReport?> Send(Transfer p, CancellationToken ct) =>
        Call(HttpMethod.Post,$"/instructions/{p.Id}",new RailOrder(p.Amount,p.Mode,p.FromBank,p.ToBank),ct);

    public Task<RailReport?> RequestReturn(Guid id, CancellationToken ct) =>
        Call(HttpMethod.Post,$"/instructions/{id}/return",null,ct);

    public void Dispose() => http.Dispose();

    private async Task<RailReport?> Call(HttpMethod method, string url, object? body, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(method,url);
        if (body is not null) request.Content = JsonContent.Create(body);
        using var response = await http.SendAsync(request,ct);
        if (response.StatusCode==HttpStatusCode.NotFound) return null;
        if (response.StatusCode==HttpStatusCode.Conflict && url.EndsWith("/return",StringComparison.Ordinal)) return null;
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<RailReport>(cancellationToken:ct);
    }
}
