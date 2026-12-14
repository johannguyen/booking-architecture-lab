namespace BookingLab.Payments;

public sealed record PaymentProfile(string Mode)
{
    internal static PaymentProfile Load(IConfiguration config) =>
        (config["BOOKING_PAYMENT_MODE"]?.Trim().ToLowerInvariant() ?? "bundled") switch
        {
            "bundled" => new("bundled"),
            "hosted" => new("hosted"),
            _ => throw new InvalidOperationException("BOOKING_PAYMENT_MODE must be bundled or hosted."),
        };
}
