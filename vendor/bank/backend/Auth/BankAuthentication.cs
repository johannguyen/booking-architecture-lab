using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.IdentityModel.Tokens;

public static class BankAuthentication
{
    public const string Dashboard = "dashboard:read";
    public const string AccountRead = "accounts:read";
    public const string AccountWrite = "accounts:write";
    public const string TransferCreate = "transfers:create";
    public const string TransferRead = "transfers:read";
    public const string TransferReturn = "transfers:return";
    public const string OwnerClaim = "bank_owner";

    public static void AddBankAuthentication(this IServiceCollection services, IConfiguration config)
    {
        var issuer = RequiredUri(config, "Auth:Issuer").AbsoluteUri.TrimEnd('/');
        var metadata = RequiredUri(config, "Auth:MetadataAddress");
        var jwks = RequiredUri(config, "Auth:JwksUri");
        var audience = config["Auth:Audience"] ?? "bank-api";
        var customer = config["Auth:CustomerClientId"] ?? "bank-web";
        var clients = (config["Auth:ServiceClientIds"] ?? "bank-integration")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToHashSet(StringComparer.Ordinal);
        var allowHttp = config.GetValue<bool>("Auth:AllowInsecureMetadata");
        if (!allowHttp && new[] { issuer, metadata.AbsoluteUri, jwks.AbsoluteUri }.Any(x => !x.StartsWith("https://", StringComparison.OrdinalIgnoreCase)))
            throw new InvalidOperationException("Keycloak issuer, metadata and JWKS require HTTPS.");
        if (clients.Contains(customer) || clients.Contains(audience))
            throw new InvalidOperationException("Human, service and resource client IDs must be different.");

        services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(options =>
        {
            options.Authority = issuer;
            options.MetadataAddress = metadata.AbsoluteUri;
            options.RequireHttpsMetadata = !allowHttp;
            options.MapInboundClaims = false;
            options.IncludeErrorDetails = false;
            options.BackchannelTimeout = TimeSpan.FromSeconds(5);
            options.BackchannelHttpHandler = new KeycloakBackchannel(metadata, jwks, issuer);
            options.TokenValidationParameters = new TokenValidationParameters
            {
                ValidateIssuer = true,
                ValidIssuer = issuer,
                IssuerValidator = (value, _, _) => value == issuer ? value :
                    throw new SecurityTokenInvalidIssuerException("Incorrect bank token issuer."),
                ValidateAudience = true,
                ValidAudience = audience,
                RequireAudience = true,
                ValidateLifetime = true,
                RequireExpirationTime = true,
                RequireSignedTokens = true,
                ValidAlgorithms = [SecurityAlgorithms.RsaSha256],
                ClockSkew = TimeSpan.FromSeconds(10),
            };
            options.Events = new JwtBearerEvents
            {
                OnTokenValidated = context =>
                {
                    if (context.Principal?.Identity is not ClaimsIdentity identity)
                    {
                        context.Fail("Token identity missing.");
                        return Task.CompletedTask;
                    }
                    var party = identity.FindFirst("azp")?.Value;
                    var subject = identity.FindFirst(JwtRegisteredClaimNames.Sub)?.Value;
                    if (identity.FindFirst("typ")?.Value != "Bearer" || string.IsNullOrWhiteSpace(subject))
                    {
                        context.Fail("Wrong token type or missing subject.");
                        return Task.CompletedTask;
                    }
                    string owner;
                    if (party == customer)
                        owner = "user:" + subject;
                    else if (party is not null && clients.Contains(party))
                        owner = "service:" + party;
                    else
                    {
                        context.Fail("Client not allowed.");
                        return Task.CompletedTask;
                    }

                    // Never honor a bank_owner supplied by the token itself.
                    foreach (var existing in identity.FindAll(OwnerClaim).ToArray()) identity.RemoveClaim(existing);
                    identity.AddClaim(new Claim(OwnerClaim, owner));
                    return Task.CompletedTask;
                }
            };
        });

        services.AddAuthorizationBuilder()
            .AddPolicy(Dashboard, Require(Dashboard))
            .AddPolicy(AccountRead, Require(AccountRead))
            .AddPolicy(AccountWrite, Require(AccountWrite))
            .AddPolicy(TransferCreate, Require(TransferCreate))
            .AddPolicy(TransferRead, Require(TransferRead))
            .AddPolicy(TransferReturn, Require(TransferReturn));

        Action<AuthorizationPolicyBuilder> Require(string scope) => builder => builder.RequireAuthenticatedUser()
            .RequireAssertion(context =>
            {
                var p = context.User;
                var roles = ClientRoles(p, audience);
                return p.FindFirst("azp")?.Value == customer ? roles.Contains("customer") : roles.Contains(scope);
            });
    }

    public static string OwnerKey(this ClaimsPrincipal user) =>
        user.FindFirst(OwnerClaim)?.Value ?? throw new InvalidOperationException("Missing validated bank owner.");

    public static bool HasResourceRole(this ClaimsPrincipal user, string resource, string role) =>
        ClientRoles(user, resource).Contains(role);

    private static HashSet<string> ClientRoles(ClaimsPrincipal p, string audience)
    {
        try
        {
            using var doc = JsonDocument.Parse(p.FindFirst("resource_access")?.Value ?? "{}");
            if (doc.RootElement.ValueKind == JsonValueKind.Object
                && doc.RootElement.TryGetProperty(audience, out var resource) && resource.ValueKind == JsonValueKind.Object
                && resource.TryGetProperty("roles", out var roles) && roles.ValueKind == JsonValueKind.Array)
                return roles.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String)
                    .Select(x => x.GetString()!).ToHashSet(StringComparer.Ordinal);
        }
        catch (JsonException) { }
        return [];
    }

    private static Uri RequiredUri(IConfiguration config, string key) =>
        Uri.TryCreate(config[key], UriKind.Absolute, out var uri)
            && uri.Scheme is "http" or "https" && string.IsNullOrEmpty(uri.UserInfo)
            ? uri : throw new InvalidOperationException($"Configure {key} as an HTTP(S) URL.");

    // Keep the advertised issuer public, but fetch signing keys over Compose DNS.
    // Only the two explicitly configured endpoints are ever accessed.
    private sealed class KeycloakBackchannel(Uri metadata, Uri jwks, string issuer)
        : DelegatingHandler(new HttpClientHandler { AllowAutoRedirect = false })
    {
        private readonly Uri _advertisedJwks = new(issuer + "/protocol/openid-connect/certs");
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (request.RequestUri == _advertisedJwks) request.RequestUri = jwks;
            if (request.RequestUri != metadata && request.RequestUri != jwks)
                throw new HttpRequestException("Unexpected Keycloak backchannel URL.");
            return base.SendAsync(request, ct);
        }
    }
}
