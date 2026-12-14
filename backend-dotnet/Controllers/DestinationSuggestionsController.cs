using System.Text;
using System.Text.Json;
using BookingLab.Auth;
using BookingLab.Data;
using BookingLab.Search;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BookingLab.Controllers;

[ApiController]
[Authorize]
[Route("api/destinations")]
public sealed class DestinationSuggestionsController : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] string? q,[FromServices] IServiceProvider services,CancellationToken token)
    {
        var query=q?.Trim() ?? "";
        var length=query.EnumerateRunes().Count();
        Response.Headers["X-Booking-Suggestions"]="FALLBACK";
        if (length>64 || query.Any(char.IsControl))
            return BadRequest(new {error="Destination query must be at most 64 characters."});
        if (length<2) return Ok(new {suggestions=Array.Empty<object>()});
        var indexed=await services.GetRequiredService<OpenSearchSuggestions>().Search(query,token);
        if (indexed is not null)
        {
            Response.Headers["X-Booking-Suggestions"]="OPENSEARCH";
            return Ok(new {suggestions=indexed});
        }
        try
        {
            using var budget=CancellationTokenSource.CreateLinkedTokenSource(token);
            budget.CancelAfter(TimeSpan.FromMilliseconds(1500));
            var result=await services.GetRequiredService<ProcedureGateway>().Api("catalog",
                JsonSerializer.Serialize(new {subject=BookingIdentity.Subject(User)}),budget.Token);
            return Ok(new {suggestions=result.Succeeded?DestinationCatalog.Suggest(result.Body,query):[]});
        }
        catch (Exception ex) when (!token.IsCancellationRequested &&
            (ProcedureGateway.IsDatabaseFailure(ex,token) || ex is JsonException or ArgumentException))
        {
            return Ok(new {suggestions=Array.Empty<object>()});
        }
    }
}
