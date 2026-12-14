using System.Buffers;
using System.Text;
using System.Text.Json;
using BookingLab.Auth;
using BookingLab.Data;
using BookingLab.Payments;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BookingLab.Controllers;

[ApiController]
[Route("api")]
[RequestSizeLimit(32768)]
public sealed class BookingController(ProcedureGateway db, BookingCache cache, BookingLab.Search.ListingSearch listingSearch, PaymentProfile paymentProfile, IConfiguration config, ILogger<BookingController> logger) : ControllerBase
{
    [AllowAnonymous]
    [HttpGet("health")]
    public Task<IActionResult> Health(CancellationToken ct) => Run("health", default, ct);

    [HttpGet("catalog")]
    public Task<IActionResult> Catalog(CancellationToken ct) => Run("catalog", default, ct);

    [HttpGet("accounts")]
    public Task<IActionResult> Accounts(CancellationToken ct) => Run("accounts", default, ct);

    [HttpGet("reservations")]
    public Task<IActionResult> Reservations(CancellationToken ct) => Run("reservations", default, ct);

    [HttpPost("accounts")]
    [Consumes("application/json")]
    public Task<IActionResult> CreateAccount([FromBody] JsonElement body, CancellationToken ct) => Run("createAccount", body, ct);

    [HttpPost("search")]
    [Consumes("application/json")]
    public Task<IActionResult> Search([FromBody] JsonElement body, CancellationToken ct) => Run("search", body, ct);

    [HttpPost("quotes")]
    [Consumes("application/json")]
    public Task<IActionResult> Quote([FromBody] JsonElement body, CancellationToken ct) => Run("quote", body, ct);

    [HttpPost("reservations")]
    [Consumes("application/json")]
    public Task<IActionResult> Reserve([FromBody] JsonElement body, CancellationToken ct) => Run("reserve", body, ct);

    [HttpPost("messages")]
    [Consumes("application/json")]
    public Task<IActionResult> Message([FromBody] JsonElement body, CancellationToken ct) => Run("message", body, ct);

    [HttpPost("reviews")]
    [Consumes("application/json")]
    public Task<IActionResult> Review([FromBody] JsonElement body, CancellationToken ct) => Run("review", body, ct);

    [Authorize(Policy = BookingIdentity.Operator)]
    [HttpPost("pricing")]
    [Consumes("application/json")]
    public Task<IActionResult> Pricing([FromBody] JsonElement body, CancellationToken ct) => Run("pricing", body, ct);

    [HttpPost("scenarios")]
    [Consumes("application/json")]
    public Task<IActionResult> Scenario([FromBody] JsonElement body, CancellationToken ct) => Run("scenario", body, ct);

    [Authorize(Policy = BookingIdentity.Operator)]
    [HttpGet("channels")]
    public Task<IActionResult> ChannelStatus(CancellationToken ct) => Run("channelStatus", default, ct);

    [Authorize(Policy = BookingIdentity.Operator)]
    [HttpPost("channels")]
    [Consumes("application/json")]
    public Task<IActionResult> Channel([FromBody] JsonElement body, CancellationToken ct) => Run("channel", body, ct);

    [HttpPost("cancellations")]
    [Consumes("application/json")]
    public Task<IActionResult> Cancel([FromBody] JsonElement body, CancellationToken ct) => Run("cancel", body, ct);

    [Authorize(Policy = BookingIdentity.Operator)]
    [HttpPost("payouts")]
    [Consumes("application/json")]
    public Task<IActionResult> Payout([FromBody] JsonElement body, CancellationToken ct) => Run("payout", body, ct);

    private async Task<IActionResult> Run(string action, JsonElement body, CancellationToken cancellation)
    {
        if (body.ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Object))
            return BadRequest(new { error = "Expected a JSON object." });
        if (action == "reserve" && paymentProfile.Mode == "hosted" && !HostedBankConnection.IsConfigured(config))
            return StatusCode(503, new { error = "Payments not configured. This app's operator must connect a Bank merchant account.", code = "PAYMENTS_NOT_CONFIGURED" });
        var subject = BookingIdentity.Subject(User);
        if (!TryHeader("Idempotency-Key", out var requestId))
            return BadRequest(new { error = "Supply at most one valid value for each request header." });
        var output = new ArrayBufferWriter<byte>();
        using (var json = new Utf8JsonWriter(output))
        {
            json.WriteStartObject();
            if (body.ValueKind == JsonValueKind.Object)
            {
                var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var item in body.EnumerateObject())
                {
                    if (item.Name.Equals("subject", StringComparison.OrdinalIgnoreCase) ||
                        item.Name.Equals("token", StringComparison.OrdinalIgnoreCase) ||
                        item.Name.Equals("roles", StringComparison.OrdinalIgnoreCase) ||
                        item.Name.Equals("paymentMode", StringComparison.OrdinalIgnoreCase) ||
                        item.Name.Equals("requestId", StringComparison.OrdinalIgnoreCase) ||
                        item.Name.Equals("_listingIds", StringComparison.OrdinalIgnoreCase))
                        continue;
                    if (!names.Add(item.Name))
                        return BadRequest(new { error = "Duplicate fields are not supported." });
                    item.WriteTo(json);
                }
            }
            if (subject is not null) json.WriteString("subject", subject);
            json.WriteString("paymentMode", paymentProfile.Mode);
            if (requestId is not null) json.WriteString("requestId", requestId);
            json.WriteEndObject();
        }
        try
        {
            var payload = Encoding.UTF8.GetString(output.WrittenSpan);
            if (action == "search" && listingSearch.Enabled)
            {
                var indexed = await cache.Read("search-index", payload, async ct =>
                {
                    if (await listingSearch.Restrict(payload, ct) is not { } restricted)
                        return new ProcedureResult(503, "{}");
                    var result = await db.Api("search", restricted, ct);
                    if (result.Status == 200 && BookingLab.Search.ListingSearch.ShouldWiden(restricted, result.Body) &&
                        await listingSearch.Restrict(payload, ct, wide: true) is { } expanded)
                        result = await db.Api("search", expanded, ct);
                    return result.Status == 200 && BookingLab.Search.ListingSearch.NeedsSqlFallback(payload,result.Body)
                        ? new ProcedureResult(503, "{}") : result;
                }, cancellation);
                if (indexed.Result.Status == 200)
                {
                    Response.Headers["X-Booking-Search"] = "OPENSEARCH";
                    Response.Headers["X-Booking-Cache"] = indexed.Status;
                    return new ContentResult { StatusCode=200,ContentType="application/json; charset=utf-8",Content=indexed.Result.Body };
                }
            }
            var (result, cacheStatus) = await cache.Read(action, payload, ct => db.Api(action, payload, ct), cancellation);
            if(action=="search") Response.Headers["X-Booking-Search"] = "SQL";
            Response.Headers["X-Booking-Cache"] = cacheStatus;
            return new ContentResult { StatusCode = result.Status, ContentType = "application/json; charset=utf-8", Content = result.Body };
        }
        catch (Exception ex) when (ProcedureGateway.IsDatabaseFailure(ex, cancellation))
        {
            logger.LogWarning("Booking procedure {Action} unavailable ({ErrorType}).", action, ex.GetType().Name);
            return StatusCode(503, new { error = "Booking database unavailable. Try again shortly." });
        }
    }

    private bool TryHeader(string name, out string? value)
    {
        value = null;
        if (!Request.Headers.TryGetValue(name, out var values)) return true;
        if (values.Count != 1 || string.IsNullOrEmpty(values[0]) || values[0]!.Length > 256 ||
            values[0]!.Any(c => c <= ' ' || c >= '\u007f' || c == ','))
            return false;
        value = values[0];
        return true;
    }
}
