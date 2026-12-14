using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;

internal sealed class ApiErrors(ILogger<ApiErrors> logger) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(HttpContext context, Exception exception, CancellationToken ct)
    {
        if (context.RequestAborted.IsCancellationRequested) return false;
        var unavailable = exception is SqlException { Number: -2 or 1205 or 51000 };
        logger.LogError(exception, "Request failed; trace {TraceId}", context.TraceIdentifier);
        await Results.Problem(statusCode: unavailable ? 503 : 500,
            title: unavailable ? "Storage temporarily unavailable" : "Unexpected server error")
            .ExecuteAsync(context);
        return true;
    }
}
