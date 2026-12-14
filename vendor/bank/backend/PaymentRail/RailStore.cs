using Microsoft.Data.SqlClient;

using static SqlDatabase;

public sealed class RailStore(SqlDatabase db)
{
    private record Instruction(long Amount, string Mode, string Result, DateTime VisibleAfter, bool Returned, string FromBank, string ToBank);
    private static async Task<Instruction?> ReadInstruction(SqlConnection c, SqlTransaction? t, Guid id, CancellationToken ct) =>
        (await Query(c,t,"SELECT Amount,Mode,Result,VisibleAfter,Returned,FromBank,ToBank FROM dbo.Instructions WHERE Id=@id",
            r=> new Instruction(r.GetInt64(0),r.GetString(1),r.GetString(2),r.GetDateTime(3),r.GetBoolean(4),r.GetString(5),r.GetString(6)),ct,("@id",id))).SingleOrDefault();

    private static RailReport Report(Guid id, Instruction row) => new(id,row.Amount,
        row.VisibleAfter>DateTime.UtcNow ? "Pending" : row.Returned ? "Returned" : row.Result,row.FromBank,row.ToBank);

    public Task<RailReport?> SendToRail(Guid id, RailOrder request, CancellationToken ct) => db.Write<RailReport?>(async(c,t) =>
    {
        await Lock(c, t, $"instruction:{id:N}", ct);
        var row = await ReadInstruction(c,t,id,ct);
        if (row is not null)
            return row.Amount==request.Amount && row.Mode==request.Mode && row.FromBank==request.FromBank && row.ToBank==request.ToBank ? Report(id,row) : null;
        var result = request.Mode=="reject" ? "Rejected" : "Settled";
        if (result=="Settled" && request.FromBank!=request.ToBank)
        {
            await LockPair(c, t, "liquidity:", request.FromBank, request.ToBank, ct);
            var debited = await Execute(c,t,
                "UPDATE dbo.Liquidity SET Balance=Balance-@n WHERE Id=@from AND Balance>=@n",ct,("@n",request.Amount),("@from",request.FromBank));
            if (debited!=1) result="Rejected";
            else await Execute(c,t,"UPDATE dbo.Liquidity SET Balance=Balance+@n WHERE Id=@to",ct,("@n",request.Amount),("@to",request.ToBank));
        }
        await Execute(c,t,"""
            INSERT dbo.Instructions(Id,Amount,Mode,Result,VisibleAfter,FromBank,ToBank)
            VALUES(@id,@n,@mode,@result,DATEADD(second,@delay,SYSUTCDATETIME()),@from,@to)
            """,ct,("@id",id),("@n",request.Amount),("@mode",request.Mode),("@result",result),
            ("@from",request.FromBank),("@to",request.ToBank),("@delay",request.Mode=="late" && result=="Settled" ? 13 : 0));
        return Report(id,(await ReadInstruction(c,t,id,ct))!);
    },ct);

    public Task<RailReport?> RailStatus(Guid id, CancellationToken ct) => db.Use(async c =>
        await ReadInstruction(c,null,id,ct) is {} p ? Report(id,p) : null,ct);

    public Task<RailReport?> ReturnOnRail(Guid id, CancellationToken ct) => db.Write<RailReport?>(async(c,t) =>
    {
        await Lock(c, t, $"instruction:{id:N}", ct);
        var row = await ReadInstruction(c,t,id,ct);
        if (row is null || row.Result!="Settled" || row.VisibleAfter>DateTime.UtcNow) return null;
        if (!row.Returned)
        {
            if (row.FromBank != row.ToBank)
            {
                await LockPair(c, t, "liquidity:", row.FromBank, row.ToBank, ct);
                var debited = await Execute(c, t,
                    "UPDATE dbo.Liquidity SET Balance=Balance-@n WHERE Id=@to AND Balance>=@n",
                    ct, ("@n", row.Amount), ("@to", row.ToBank));
                if (debited != 1) return null;
                await Execute(c, t, "UPDATE dbo.Liquidity SET Balance=Balance+@n WHERE Id=@from",
                    ct, ("@n", row.Amount), ("@from", row.FromBank));
            }
            await Execute(c,t,"UPDATE dbo.Instructions SET Returned=1 WHERE Id=@id",ct,("@id",id));
        }
        return new RailReport(id,row.Amount,"Returned",row.FromBank,row.ToBank);
    },ct);
}
