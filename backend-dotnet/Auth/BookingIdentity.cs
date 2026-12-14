using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.IdentityModel.Tokens;

namespace BookingLab.Auth;

internal static class BookingIdentity
{
    internal const string Operator = "booking-operator";
    private const string Audience = "booking-api";
    private const string WebClient = "booking-web";

    internal static void AddBookingIdentity(this IServiceCollection services, IConfiguration config)
    {
        var issuer = config["Auth:Issuer"] ?? "http://localhost:8190/realms/booking-lab";
        var metadata = config["Auth:MetadataAddress"] ??
            "http://keycloak:8080/realms/booking-lab/.well-known/openid-configuration";
        var allowHttp = config.GetValue<bool>("Auth:AllowHttpMetadata");
        var issuerUri = RequireEndpoint(issuer, allowHttp, "Auth:Issuer");
        var metadataUri = RequireEndpoint(metadata, allowHttp, "Auth:MetadataAddress");

        services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(options =>
        {
            options.Authority = issuer;
            options.MetadataAddress = metadata;
            options.RequireHttpsMetadata = !allowHttp;
            options.BackchannelTimeout = TimeSpan.FromSeconds(5);
            options.BackchannelHttpHandler = new IssuerBackchannel(issuerUri, metadataUri);
            options.MapInboundClaims = false;
            options.IncludeErrorDetails = false;
            options.TokenValidationParameters = new TokenValidationParameters
            {
                ValidateIssuer = true,
                IssuerValidator = (value, _, _) => value == issuer ? value :
                    throw new SecurityTokenInvalidIssuerException("Unexpected token issuer."),
                ValidateAudience = true,
                ValidAudience = Audience,
                IgnoreTrailingSlashWhenValidatingAudience = false,
                ValidateLifetime = true,
                RequireExpirationTime = true,
                ValidateIssuerSigningKey = true,
                RequireSignedTokens = true,
                ValidAlgorithms = [SecurityAlgorithms.RsaSha256],
                ClockSkew = TimeSpan.FromSeconds(30),
            };
            options.Events = new JwtBearerEvents
            {
                OnTokenValidated = context =>
                {
                    if (context.Principal is not { } principal
                        || SingleClaim(principal, "azp") != WebClient
                        || Subject(principal) is null)
                        context.Fail("Token is not authorized for the booking API.");
                    return Task.CompletedTask;
                },
            };
        });
        services.AddAuthorizationBuilder()
            .SetDefaultPolicy(new AuthorizationPolicyBuilder().RequireAuthenticatedUser()
                .RequireAssertion(context => HasRole(context.User, "customer")).Build())
            .AddPolicy(Operator, policy => policy.RequireAuthenticatedUser()
                .RequireAssertion(context => HasRole(context.User, "customer") && HasRole(context.User, "operator")));
    }

    internal static Uri RequireEndpoint(string value, bool allowHttp, string setting)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var address) || !string.IsNullOrEmpty(address.UserInfo) ||
            !(address.Scheme == "https" || (allowHttp && address.Scheme == "http")))
            throw new InvalidOperationException($"{setting} must be an HTTPS URL (HTTP requires the isolated lab opt-in).");
        return address;
    }

    internal static string? Subject(ClaimsPrincipal principal)
    {
        var value = SingleClaim(principal, "sub");
        return value is { Length: > 0 and <= 200 } && !string.IsNullOrWhiteSpace(value) && !value.Any(char.IsControl) ? value : null;
    }

    private static string? SingleClaim(ClaimsPrincipal principal, string type)
    {
        var claims = principal.FindAll(type).Take(2).ToArray();
        return claims.Length == 1 ? claims[0].Value : null;
    }

    private static bool HasRole(ClaimsPrincipal principal, string role)
    {
        var value = SingleClaim(principal, "resource_access");
        if (value is null) return false;
        try
        {
            using var claims = JsonDocument.Parse(value);
            return claims.RootElement.ValueKind == JsonValueKind.Object &&
                claims.RootElement.TryGetProperty(Audience, out var client) && client.ValueKind == JsonValueKind.Object &&
                client.TryGetProperty("roles", out var roles) && roles.ValueKind == JsonValueKind.Array &&
                roles.EnumerateArray().Any(item => item.ValueKind == JsonValueKind.String && item.GetString() == role);
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private sealed class IssuerBackchannel(Uri issuer, Uri metadata)
        : DelegatingHandler(new SocketsHttpHandler { AllowAutoRedirect = false })
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            // Keycloak may advertise a public JWKS address unreachable from an API container.
            // Fetch keys only from the discovered realm's configured network endpoint.
            var target = request.RequestUri;
            if (target is null)
                throw new HttpRequestException("Missing identity metadata URL.");
            if (target == metadata)
                return base.SendAsync(request, token);

            var issuerRoot = issuer.AbsolutePath.TrimEnd('/') + "/";
            var discoverySuffix = "/.well-known/openid-configuration";
            var metadataRoot = metadata.AbsolutePath.EndsWith(discoverySuffix, StringComparison.Ordinal)
                ? metadata.AbsolutePath[..^discoverySuffix.Length].TrimEnd('/') + "/" : null;
            if (metadataRoot is not null && SameOrigin(target, issuer) &&
                target.AbsolutePath.StartsWith(issuerRoot, StringComparison.Ordinal))
            {
                var endpoint = target.AbsolutePath[issuerRoot.Length..];
                if (endpoint != "protocol/openid-connect/certs")
                    throw new HttpRequestException("Unexpected Keycloak signing-key path.");
                request.RequestUri = new Uri(new Uri(metadata.GetLeftPart(UriPartial.Authority)), metadataRoot + endpoint);
                return base.SendAsync(request, token);
            }
            if (metadataRoot is not null && SameOrigin(target, metadata) &&
                target.AbsolutePath == metadataRoot + "protocol/openid-connect/certs")
                return base.SendAsync(request, token);
            throw new HttpRequestException("Unexpected Keycloak signing-key origin.");
        }

        private static bool SameOrigin(Uri a, Uri b) =>
            string.Equals(a.Scheme, b.Scheme, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(a.IdnHost, b.IdnHost, StringComparison.OrdinalIgnoreCase) && a.Port == b.Port &&
            string.IsNullOrEmpty(a.UserInfo);
    }
}
