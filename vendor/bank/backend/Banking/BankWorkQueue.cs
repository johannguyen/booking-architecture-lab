using static SqlDatabase;

public sealed partial class BankStore
{
    internal Task<List<Guid>> LeaseChecks(Guid token, int batch, CancellationToken ct) =>
        db.Use(c => Query(c, null, """
            ;WITH due AS (
                SELECT TOP(@batch) TransferId, CheckAfter, CheckToken
                FROM dbo.Outbox WITH (UPDLOCK, READPAST, ROWLOCK)
                WHERE CheckAfter <= SYSUTCDATETIME()
                ORDER BY CheckAfter, TransferId
            )
            UPDATE due SET CheckAfter=DATEADD(second,8,SYSUTCDATETIME()),CheckToken=@token
            OUTPUT inserted.TransferId;
            """, r => r.GetGuid(0), ct, ("@token",token), ("@batch",batch)), ct);

    internal Task<bool> MarkAttempt(Guid id, Guid token, CancellationToken ct) => db.Write(async (c,t) =>
    {
        await Lock(c,t,$"transfer:{id:N}",ct);
        return await Execute(c,t,"""
            UPDATE o SET State='Attempted'
            FROM dbo.Outbox o JOIN dbo.Transfers p ON o.TransferId=p.Id
            WHERE o.TransferId=@id AND o.CheckToken=@token
              AND o.CheckAfter>SYSUTCDATETIME()
              AND p.State='Pending' AND p.Deadline>SYSUTCDATETIME()
              AND o.State IN ('Ready','Attempted');
            """,ct,("@id",id),("@token",token)) == 1;
    },ct);

    internal Task<int> FinishCheck(Guid id, Guid token, bool failed, CancellationToken ct) =>
        db.Write(async (c,t) =>
        {
            await Lock(c,t,$"transfer:{id:N}",ct);
            return await Execute(c,t,"""
                UPDATE o SET CheckToken=NULL, CheckAfter=
                    CASE WHEN p.State IN ('Rejected','Returned')
                              OR (p.State='RestoredUnconfirmed' AND o.State='Final')
                              OR (p.State='Settled' AND p.CreatedAt<=DATEADD(day,-1,SYSUTCDATETIME()))
                        THEN NULL
                        ELSE DATEADD(millisecond,CASE WHEN @failed=1 THEN 2000
                            WHEN p.State='Settled' THEN 30000 WHEN p.State='RestoredUnconfirmed' THEN 2500 ELSE 500 END,SYSUTCDATETIME()) END
                FROM dbo.Outbox o JOIN dbo.Transfers p ON p.Id=o.TransferId
                WHERE o.TransferId=@id AND o.CheckToken=@token;
                """,ct,("@id",id),("@token",token),("@failed",failed));
        },ct);

    internal Task<List<Guid>> Expired(CancellationToken ct) => db.Use(c => Query(c,null,"""
        SELECT TOP(64) Id FROM dbo.Transfers WHERE State='Pending' AND Deadline<=SYSUTCDATETIME()
        ORDER BY Deadline,Id
        """, r=>r.GetGuid(0),ct),ct);

    internal Task<int> RestoreExpired(Guid id, CancellationToken ct) => db.Write(async(c,t) =>
    {
        await Lock(c,t,$"transfer:{id:N}",ct);
        var source = (await Query(c,t,"""
            SELECT FromId FROM dbo.Transfers WHERE Id=@id AND State='Pending' AND Deadline<=SYSUTCDATETIME()
            """,r=>r.GetString(0),ct,("@id",id))).SingleOrDefault();
        if (source is null) return 0;
        await Lock(c,t,"account:"+source,ct);
        return await Execute(c,t,"""
            UPDATE a SET Reserved=a.Reserved-p.Amount FROM dbo.Accounts a
            JOIN dbo.Transfers p ON p.FromId=a.Id WHERE p.Id=@id;
            UPDATE dbo.Transfers SET State='RestoredUnconfirmed',Restored=1 WHERE Id=@id;
            UPDATE dbo.Outbox SET State='Final',CheckAfter=NULL,CheckToken=NULL WHERE TransferId=@id AND State='Ready';
            """,ct,("@id",id));
    },ct);
}
