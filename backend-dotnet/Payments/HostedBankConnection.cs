namespace BookingLab.Payments;

// These trusted deployment values are never populated from a visitor's request.
internal static class HostedBankConnection
{
    internal static string? ApiUrl(IConfiguration config) => Read(config, "BANK_API_URL", "HostedBank:Url");
    internal static string? TokenUrl(IConfiguration config) => Read(config, "BANK_TOKEN_ENDPOINT", "HostedBank:TokenEndpoint");
    internal static string? Secret(IConfiguration config) => Read(config, "BANK_MERCHANT_CLIENT_SECRET", "HostedBank:ClientSecret");

    internal static string ClientId(IConfiguration config) =>
        Read(config, "BANK_MERCHANT_CLIENT_ID", "HostedBank:ClientId") ?? "booking-checkout";

    internal static bool IsConfigured(IConfiguration config)
    {
        if (!Enabled(config, "BANK_MERCHANT_CONFIGURED")) return false;
        try
        {
            _ = Api(config);
            _ = Token(config);
            _ = ReturnUrl(config);
            return !string.IsNullOrWhiteSpace(ClientId(config));
        }
        catch (InvalidOperationException)
        {
            return false;
        }
    }

    internal static Uri Api(IConfiguration config)
    {
        var address = Require(ApiUrl(config), config, "BANK_API_URL");
        return new Uri(address.AbsoluteUri.TrimEnd('/') + "/", UriKind.Absolute);
    }

    internal static Uri Token(IConfiguration config) =>
        Require(TokenUrl(config), config, "BANK_TOKEN_ENDPOINT");

    internal static string? ReturnUrl(IConfiguration config)
    {
        var value = config["BOOKING_BANK_RETURN_URL"];
        if (string.IsNullOrEmpty(value)) return null; // Optional legacy-provider compatibility.
        var address = Require(value, config, "BOOKING_BANK_RETURN_URL", allowGateway: false);
        if (address.AbsolutePath != "/payment-return")
            throw new InvalidOperationException("BOOKING_BANK_RETURN_URL must have the /payment-return path.");
        return address.AbsoluteUri;
    }

    private static string? Read(IConfiguration config, string current, string legacy) =>
        config[current] ?? config[legacy];

    private static bool Enabled(IConfiguration config, string key) =>
        bool.TryParse(config[key], out var value) && value;

    private static Uri Require(string? value, IConfiguration config, string name, bool allowGateway = true)
    {
        // The Banking OAuth credentials are never transmitted over plain HTTP outside
        // the explicit local loopback/host-gateway setup.
        if (Uri.TryCreate(value, UriKind.Absolute, out var address) &&
            !string.IsNullOrEmpty(address.Host) && address.Port > 0 && string.IsNullOrEmpty(address.UserInfo) &&
            string.IsNullOrEmpty(address.Query) && string.IsNullOrEmpty(address.Fragment) &&
            (address.Scheme == "https" ||
             (Enabled(config, "BANK_ALLOW_INSECURE_HTTP") && address.Scheme == "http" &&
              (address.IsLoopback || (allowGateway && address.IdnHost == "host.docker.internal")))))
            return address;

        throw new InvalidOperationException($"{name} must be an absolute HTTPS URL. Plain HTTP is only permitted for explicit local lab development.");
    }
}
