using Microsoft.AspNetCore.Mvc;

[ApiController]
[Route("instructions")]
public sealed class RailController : ControllerBase
{
    [HttpPost("{id:guid}")]
    public async Task<IActionResult> Submit(Guid id, [FromBody] RailOrder order, [FromServices] RailStore store,
        CancellationToken ct)
    {
        if (id == Guid.Empty || !LabScenarios.IsValid(order.Amount, order.Mode) ||
            !LabScenarios.IsBank(order.FromBank) || !LabScenarios.IsBank(order.ToBank))
            return BadRequest(new { error = "Invalid rail instruction." });
        var report = await store.SendToRail(id, order, ct);
        return report is null ? Conflict(new { error = "Reference payload mismatch." }) : Ok(report);
    }

    [HttpGet("{id:guid}")]
    public async Task<IActionResult> Status(Guid id, [FromServices] RailStore store, CancellationToken ct) =>
        await store.RailStatus(id, ct) is { } report ? Ok(report) : NotFound();

    [HttpPost("{id:guid}/return")]
    public async Task<IActionResult> Return(Guid id, [FromServices] RailStore store, CancellationToken ct) =>
        await store.ReturnOnRail(id, ct) is { } report ? Ok(report)
            : Conflict(new { error = "Only a settled instruction with sufficient rail liquidity can be returned." });
}
