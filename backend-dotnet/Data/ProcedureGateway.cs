using System.Data;
using Microsoft.Data.SqlClient;

namespace BookingLab.Data;

public sealed record ProcedureResult(int Status, string Body)
{
    public bool Succeeded => Status is >= 200 and < 300;
}

public sealed class ProcedureGateway(IConfiguration config)
{
    private readonly string? connection = config.GetConnectionString("Booking");

    public Task<ProcedureResult> Api(string action, string json, CancellationToken token) =>
        Call("booking.Api", action, json, token);

    public Task<ProcedureResult> Work(string action, string json, CancellationToken token) =>
        Call("booking.Work", action, json, token);

    private async Task<ProcedureResult> Call(string procedure, string action, string json, CancellationToken token)
    {
        if (string.IsNullOrWhiteSpace(connection))
            throw new InvalidOperationException("ConnectionStrings__Booking is required.");
        await using var db = new SqlConnection(connection);
        await db.OpenAsync(token);
        await using var call = db.CreateCommand();
        call.CommandText = procedure;
        call.CommandType = CommandType.StoredProcedure;
        call.CommandTimeout = 8;
        call.Parameters.Add("@action", SqlDbType.NVarChar, 48).Value = action;
        call.Parameters.Add("@payload", SqlDbType.NVarChar, -1).Value = json;
        await using var row = await call.ExecuteReaderAsync(CommandBehavior.SingleRow, token);
        if (!await row.ReadAsync(token))
            throw new InvalidOperationException("Booking procedure returned no result.");
        var status = row.GetInt32(row.GetOrdinal("StatusCode"));
        var body = row.GetString(row.GetOrdinal("Body"));
        if (status is < 200 or > 599)
            throw new InvalidOperationException("Booking procedure returned an invalid status.");
        return new(status, body);
    }

    public static bool IsDatabaseFailure(Exception exception, CancellationToken request) =>
        !request.IsCancellationRequested && exception is SqlException or InvalidOperationException or TimeoutException or OperationCanceledException;
}
