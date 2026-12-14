using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

[ApiController, Authorize]
[Route("api")]
public sealed class BankController : ControllerBase
{
    [HttpPost("accounts")]
    [Authorize(Policy = BankAuthentication.AccountWrite)]
    public async Task<IActionResult> Provision([FromHeader(Name="Idempotency-Key")] Guid requestId,
        [FromBody] NewAccount account, [FromServices] BankStore store, CancellationToken ct)
    {
        if (User.OwnerKey() != "service:booking-provisioner") return Forbid();
        if (requestId == Guid.Empty || string.IsNullOrWhiteSpace(account.Name) || account.Name.Trim().Length>80 ||
            account.StartingAmount != 100000 || account.Bank != "A")
            return BadRequest(new {error="A stable UUID and the fixed lab funding policy are required."});
        var result=await store.ProvisionBookingAccount(requestId,account.Name.Trim(),ct);
        return result is null ? Conflict(new {error="Provisioning key payload mismatch."}) : StatusCode(201,result);
    }

    [HttpPost("transfers")]
    [Authorize(Policy = BankAuthentication.TransferCreate)]
    public async Task<IActionResult> CreateTransfer([FromHeader(Name = "Idempotency-Key")] string? keyHeader,
        [FromBody] TransferRequest request, [FromServices] BankStore store, CancellationToken ct)
    {
        if (!Guid.TryParse(keyHeader, out var key) || key == Guid.Empty || !LabScenarios.IsValid(request.Amount, request.Mode) ||
            request.FromAccount <= 0 || request.ToAccount <= 0 || request.FromAccount == request.ToAccount)
            return BadRequest(new { error = "Supply a UUID idempotency key, an amount in cents, two different test accounts, and a valid scenario." });
        if (User.OwnerKey() != "service:booking-worker" || !await store.IsBookingAccount(request.FromAccount, ct)) return Forbid();
        var created = await store.Create(key, request, ct);
        if (created.Error is not null) return Conflict(new { error = created.Error });
        if (!created.Replayed && Request.Headers["X-Lab-Fault"] == "lose-reply")
            return Problem("Simulated response loss after commit. Retry with the same idempotency key.", statusCode: 503);
        return AcceptedAtAction(nameof(TransferDetails), new { id = created.Id }, new { id = created.Id, replayed = created.Replayed });
    }

    [HttpGet("transfers/{id:guid}")]
    [Authorize(Policy = BankAuthentication.TransferRead)]
    public async Task<IActionResult> TransferDetails(Guid id, [FromServices] BankStore store, CancellationToken ct) =>
        User.OwnerKey() == "service:booking-worker" && await store.Find(id, ct) is { } transfer &&
          await store.IsBookingAccount(transfer.FromAccount, ct) ? Ok(transfer) : NotFound();

    [HttpPost("transfers/{id:guid}/return")]
    [Authorize(Policy = BankAuthentication.TransferReturn)]
    public async Task<IActionResult> ReturnTransfer(Guid id, [FromServices] BankStore store,
        [FromServices] RailClient rail, CancellationToken ct)
    {
        var transfer = await store.Find(id, ct);
        if (User.OwnerKey() != "service:booking-worker" || transfer is null || !await store.IsBookingAccount(transfer.FromAccount, ct)) return NotFound();
        if (transfer.State == "Returned") return Ok(transfer);
        if (transfer.State != "Settled") return Conflict(new { error = "Only a settled transfer can be returned." });
        try
        {
            var report = await rail.RequestReturn(id, ct);
            if (report is null) return Conflict(new { error = "The rail could not return this transfer." });
            await store.Apply(report, ct);
            return Ok(await store.Find(id, ct));
        }
        catch (HttpRequestException)
        {
            return Problem("Rail outcome unavailable. The reconciliation worker will check for a completed return.", statusCode: 503);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return Problem("Rail request timed out. The reconciliation worker will check the transfer.", statusCode: 503);
        }
    }
}
