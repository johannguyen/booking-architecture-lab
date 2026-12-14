using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Serialization;

namespace BookingLab.Auth;

internal sealed class BankMachineTokens(IHttpClientFactory clients, IConfiguration config, TimeProvider time)
{
    internal const string Payment = "booking-bank";
    internal const string Provision = "booking-bank-provision";
    internal const string Identity = "booking-bank-identity";

    private readonly Slot payments = new();
    private readonly Slot provisioning = new();

    internal async Task<MachineToken> Get(string role, string? rejected, CancellationToken cancellation)
    {
        var provision = role == Provision;
        var slot = provision ? provisioning : payments;
        await slot.Guard.WaitAsync(cancellation);
        try
        {
            if (slot.Current is { } current && slot.RefreshAt > time.GetUtcNow() && current != rejected)
                return new(current, true);
            slot.Current = null;
            var clientId = config[provision ? "BankAuth:ProvisionClientId" : "BankAuth:ClientId"];
            var secret = config[provision ? "BankAuth:ProvisionClientSecret" : "BankAuth:ClientSecret"];
            var endpoint = config["BankAuth:TokenEndpoint"];
            if (string.IsNullOrEmpty(clientId) || string.IsNullOrEmpty(secret) || string.IsNullOrEmpty(endpoint))
                throw new HttpRequestException("Bank service identity is not configured.");
            if (clientId != (provision ? "booking-provisioner" : "booking-worker"))
                throw new HttpRequestException("Unexpected bank service identity.");

            var address = BookingIdentity.RequireEndpoint(endpoint,
                config.GetValue<bool>("Auth:AllowHttpMetadata"), "BankAuth:TokenEndpoint");
            using var client = clients.CreateClient(Identity);
            using var form = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["grant_type"] = "client_credentials",
                ["client_id"] = clientId,
                ["client_secret"] = secret,
            });
            using var response = await client.PostAsync(address, form, cancellation);
            response.EnsureSuccessStatusCode();
            var token = await response.Content.ReadFromJsonAsync<TokenResponse>(cancellation);
            if (string.IsNullOrWhiteSpace(token?.AccessToken) || token.ExpiresIn <= 0 ||
                !string.Equals(token.Type, "Bearer", StringComparison.OrdinalIgnoreCase))
                throw new HttpRequestException("Invalid bank service token response.");

            var life = Math.Min(3600, token.ExpiresIn);
            var margin = Math.Min(30, life / 5);
            slot.Current = token.AccessToken;
            slot.RefreshAt = time.GetUtcNow().AddSeconds(life - margin);
            return new(token.AccessToken, false);
        }
        finally
        {
            slot.Guard.Release();
        }
    }

    private sealed class Slot
    {
        internal readonly SemaphoreSlim Guard = new(1, 1);
        internal string? Current;
        internal DateTimeOffset RefreshAt;
    }

    internal sealed record MachineToken(string Value, bool Reused);

    private sealed record TokenResponse(
        [property: JsonPropertyName("access_token")] string? AccessToken,
        [property: JsonPropertyName("token_type")] string? Type,
        [property: JsonPropertyName("expires_in")] int ExpiresIn);
}

internal sealed class BankBearerHandler(BankMachineTokens tokens, string role) : DelegatingHandler
{
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellation)
    {
        var current = await tokens.Get(role, null, cancellation);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", current.Value);
        var response = await base.SendAsync(request, cancellation);
        if (response.StatusCode != HttpStatusCode.Unauthorized || !current.Reused)
            return response;

        response.Dispose();
        // Keep the method, body, and immutable bank idempotency key exactly as they were.
        using var retry = new HttpRequestMessage(request.Method, request.RequestUri)
        {
            Version = request.Version,
            VersionPolicy = request.VersionPolicy,
        };
        foreach (var header in request.Headers)
            retry.Headers.TryAddWithoutValidation(header.Key, header.Value);
        if (request.Content is { } body)
        {
            retry.Content = new ByteArrayContent(await body.ReadAsByteArrayAsync(cancellation));
            foreach (var header in body.Headers)
                retry.Content.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }
        var fresh = await tokens.Get(role, current.Value, cancellation);
        retry.Headers.Authorization = new AuthenticationHeaderValue("Bearer", fresh.Value);
        return await base.SendAsync(retry, cancellation);
    }
}
