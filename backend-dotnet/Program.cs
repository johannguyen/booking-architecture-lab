using BookingLab.Auth;
using BookingLab.Data;
using BookingLab.Payments;

var builder = WebApplication.CreateBuilder(args);
var role = builder.Configuration["BOOKING_ROLE"] ?? "api";
if (role is not ("api" or "worker"))
    throw new InvalidOperationException("BOOKING_ROLE must be api or worker.");

var paymentProfile = PaymentProfile.Load(builder.Configuration);
builder.Services.AddSingleton(paymentProfile);
builder.Services.AddControllers();
builder.Services.AddSingleton<ProcedureGateway>();
BookingLab.Search.SearchRegistration.AddDestinationSuggestions(builder.Services, role == "worker");
if (role == "api")
{
    builder.Services.AddBookingIdentity(builder.Configuration);
    builder.Services.AddSingleton<BookingCache>();
}
if (role == "worker")
{
    builder.Services.AddSingleton(TimeProvider.System);
    builder.Services.AddSingleton<BankMachineTokens>();
    builder.Services.AddHttpClient(BankMachineTokens.Identity, client =>
        client.Timeout = TimeSpan.FromSeconds(4))
        .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false });
    foreach (var identity in new[] { BankMachineTokens.Payment, BankMachineTokens.Provision, BankMachineTokens.Checkout })
    {
        builder.Services.AddHttpClient(identity, client =>
        {
            var hosted = identity == BankMachineTokens.Checkout;
            var url = hosted ? builder.Configuration["HostedBank:Url"] : builder.Configuration["BankUrl"] ?? "http://bank:8080";
            if (string.IsNullOrWhiteSpace(url))
                throw new InvalidOperationException("HostedBank__Url must be configured for hosted checkout.");
            client.BaseAddress = BookingIdentity.RequireEndpoint(url.TrimEnd('/') + "/",
                builder.Configuration.GetValue<bool>("Auth:AllowHttpMetadata"), hosted ? "HostedBank:Url" : "BankUrl");
            client.Timeout = TimeSpan.FromSeconds(10);
        }).ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false })
            .AddHttpMessageHandler(provider => new BankBearerHandler(provider.GetRequiredService<BankMachineTokens>(), identity));
    }
    builder.Services.AddHostedService<PaymentWorker>();
    if (paymentProfile.Mode == "bundled") builder.Services.AddHostedService<AccountProvisioner>();
}

var app = builder.Build();
app.Use(async (context, next) =>
{
    if (context.Request.Path.StartsWithSegments("/api"))
    {
        context.Response.Headers["X-Booking-Backend"] = "dotnet";
        context.Response.Headers["X-Booking-Cache"] = "BYPASS";
        context.Response.Headers.CacheControl = "no-store";
        context.Response.Headers.XContentTypeOptions = "nosniff";
        context.Response.OnStarting(() =>
        {
            if (context.Response.StatusCode == 503)
                context.Response.Headers.RetryAfter = "2";
            return Task.CompletedTask;
        });
    }
    await next();
});
if (role == "api")
{
    app.UseAuthentication();
    app.UseAuthorization();
    app.MapControllers().RequireAuthorization();
}
else
    app.MapGet("/api/health", async (ProcedureGateway db, CancellationToken token) =>
    {
        try
        {
            var result = await db.Api("health", "{}", token);
            return Results.Content(result.Body, "application/json", statusCode: result.Status);
        }
        catch (Exception ex) when (ProcedureGateway.IsDatabaseFailure(ex, token))
        {
            return Results.Json(new { error = "Booking database unavailable." }, statusCode: 503);
        }
    });
app.Run();
