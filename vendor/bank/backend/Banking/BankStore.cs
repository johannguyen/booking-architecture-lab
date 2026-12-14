using Microsoft.Data.SqlClient;

using static SqlDatabase;

public sealed partial class BankStore(SqlDatabase db)
{
    private const string TransferColumns = """
        SELECT t.Id,t.Amount,t.Mode,t.State,t.Restored,t.CreatedAt,t.Deadline,o.State,t.FromId,t.ToId,a.AccountNumber,b.AccountNumber,a.BankSide,b.BankSide
        FROM dbo.Transfers t JOIN dbo.Outbox o ON t.Id=o.TransferId
        JOIN dbo.Accounts a ON a.Id=t.FromId JOIN dbo.Accounts b ON b.Id=t.ToId
        """;

    private static Transfer ReadTransfer(SqlDataReader r) => new(r.GetGuid(0),r.GetInt64(1),r.GetString(2),
        r.GetString(3),r.GetBoolean(4),DateTime.SpecifyKind(r.GetDateTime(5),DateTimeKind.Utc),
        DateTime.SpecifyKind(r.GetDateTime(6),DateTimeKind.Utc),r.GetString(7),
        r.GetString(8),r.GetString(9),r.GetInt64(10),r.GetInt64(11),r.GetString(12),r.GetString(13));

    public Task<Transfer?> Find(Guid id, CancellationToken ct) => db.Use(async c =>
        (await Query(c,null,TransferColumns + " WHERE t.Id=@id",ReadTransfer,ct,("@id",id))).SingleOrDefault(), ct);

    private const string AccountColumns = "SELECT Id, AccountNumber, CustomerName, BankSide, Posted, Reserved FROM dbo.Accounts";
    private static Account ReadAccount(SqlDataReader r) => new(r.GetString(0),r.GetInt64(1),r.GetString(2),
        r.GetString(3),r.GetInt64(4),r.GetInt64(5));

    public Task<Account?> GetAccount(long number, CancellationToken ct) => db.Use(async c =>
        (await Query(c,null,AccountColumns+" WHERE AccountNumber=@number",ReadAccount,ct,("@number",number))).SingleOrDefault(),ct);

    public Task<bool> IsBookingAccount(long number, CancellationToken ct) => db.Use(async c =>
        (await Query(c,null,"SELECT AccountNumber FROM dbo.Accounts WHERE AccountNumber=@number AND BookingServiceOwned=1",
            r=>r.GetInt64(0),ct,("@number",number))).Count == 1, ct);

    public Task<Account?> ProvisionBookingAccount(Guid key, string name, CancellationToken ct) => db.Write<Account?>(async (c,t) =>
    {
        await Lock(c,t,$"provision:{key:N}",ct);
        var previous=(await Query(c,t,AccountColumns+" WHERE ProvisionRequest=@key",ReadAccount,ct,("@key",key))).SingleOrDefault();
        if(previous is not null) return previous.Name == name ? previous : null;
        var id=Guid.NewGuid().ToString("N")[..16];
        await Execute(c,t,"""
            INSERT dbo.Accounts(Id,Posted,AccountNumber,CustomerName,BankSide,ProvisionRequest,BookingServiceOwned)
            VALUES(@id,100000,NEXT VALUE FOR dbo.AccountNumberSequence,@name,'A',@key,1)
            """,ct,("@id",id),("@name",name),("@key",key));
        return (await Query(c,t,AccountColumns+" WHERE Id=@id",ReadAccount,ct,("@id",id))).Single();
    },ct);

    public Task<Account> CreateAccount(NewAccount account, CancellationToken ct) => db.Write(async(c,t) =>
    {
        var id = Guid.NewGuid().ToString("N")[..16];
        // The sequence is not rolled back; gaps are valid and account numbers are never reused.
        await Execute(c,t,"""
            INSERT dbo.Accounts(Id,Posted,AccountNumber,CustomerName,BankSide)
            VALUES(@id,@opening,NEXT VALUE FOR dbo.AccountNumberSequence,@name,@bank)
            """,ct,("@id",id),("@opening",account.StartingAmount),("@name",account.Name!.Trim()),("@bank",account.Bank!));
        return (await Query(c,t,AccountColumns+" WHERE Id=@id",ReadAccount,ct,("@id",id))).Single();
    },ct);

    public Task<List<Account>> ListAccounts(long after, int take, CancellationToken ct) => db.Use(c =>
        Query(c, null, AccountColumns + " WHERE AccountNumber>@after ORDER BY AccountNumber OFFSET 0 ROWS FETCH NEXT @take ROWS ONLY",
            ReadAccount, ct, ("@after", after), ("@take", take)), ct);

    public Task<object> Dashboard(CancellationToken ct) => db.Use<object>(async c => new
    {
        accounts = await Query(c,null,AccountColumns+" ORDER BY AccountNumber",ReadAccount,ct),
        transfers = await Query(c,null,TransferColumns + " ORDER BY t.CreatedAt DESC OFFSET 0 ROWS FETCH NEXT 50 ROWS ONLY",ReadTransfer,ct),
        journal = await Query(c,null, """
            SELECT TOP (100) TransferId,Kind,Debit,Credit,Amount FROM dbo.Journal ORDER BY Number DESC
            """, r => new { transferId=r.GetGuid(0), kind=r.GetString(1), debit=r.GetString(2),
            credit=r.GetString(3), amount=r.GetInt64(4) },ct)
    },ct);

    public Task<CreateResult> Create(Guid key, TransferRequest request, CancellationToken ct) =>
        db.Write(async (c,t) =>
        {
            await Lock(c, t, $"request:{key:N}", ct);
            var prior = (await Query(c,t,TransferColumns + " WHERE t.RequestKey=@key",ReadTransfer,ct,("@key",key))).SingleOrDefault();
            if (prior is not null)
                return prior.Amount==request.Amount && prior.Mode==request.Mode &&
                       prior.FromAccount==request.FromAccount && prior.ToAccount==request.ToAccount
                    ? new CreateResult(prior.Id,true)
                    : new CreateResult(Guid.Empty,false,"Key already used with a different payload.");
            var accounts = await Query(c,t,AccountColumns+" WHERE AccountNumber IN (@from,@to)",ReadAccount,ct,
                ("@from",request.FromAccount),("@to",request.ToAccount));
            if (accounts.Count!=2) return new CreateResult(Guid.Empty,false,"Choose existing source and recipient accounts.");
            var from=accounts.Single(a=>a.AccountNumber==request.FromAccount);
            var to=accounts.Single(a=>a.AccountNumber==request.ToAccount);
            await LockPair(c, t, "account:", from.Id, to.Id, ct);
            var reserved = await Execute(c,t,"""
                UPDATE dbo.Accounts SET Reserved=Reserved+@amount
                WHERE Id=@fromId AND Posted-Reserved>=@amount
                """,ct,("@amount",request.Amount),("@fromId",from.Id));
            if (reserved!=1) return new CreateResult(Guid.Empty,false,"Insufficient available funds.");
            var id = Guid.NewGuid();
            await Execute(c,t,"""
                INSERT dbo.Transfers(Id,RequestKey,Amount,Mode,Deadline,FromId,ToId)
                    VALUES(@id,@key,@amount,@mode,DATEADD(second,10,SYSUTCDATETIME()),@fromId,@toId);
                INSERT dbo.Outbox(TransferId) VALUES(@id);
                """,ct,("@id",id),("@key",key),("@amount",request.Amount),("@mode",request.Mode!),("@fromId",from.Id),("@toId",to.Id));
            return new CreateResult(id,false);
        },ct);

    public Task<int> Apply(RailReport report, CancellationToken ct) => db.Write(async(c,t) =>
    {
        await Lock(c, t, $"transfer:{report.Id:N}", ct);
        var p = (await Query(c,t,TransferColumns + " WHERE t.Id=@id",ReadTransfer,ct,("@id",report.Id))).SingleOrDefault();
        if (p is null || p.Amount!=report.Amount || p.FromBank!=report.FromBank || p.ToBank!=report.ToBank) throw new InvalidOperationException("Unmatched rail report.");
        if (p.State is "Returned" or "Rejected") return 0;
        if (report.State is not ("Settled" or "Returned" or "Rejected"))
            throw new InvalidOperationException("Unsupported rail report state.");
        await LockPair(c, t, "account:", p.FromId, p.ToId, ct);
        var amount = p.Amount;
        var sourceDeposit = $"Deposit:{p.FromAccount}";
        var recipientDeposit = $"Deposit:{p.ToAccount}";
        var sourceCash = $"SettlementCash:{p.FromBank}";
        var recipientCash = $"SettlementCash:{p.ToBank}";
        if (report.State is "Settled" or "Returned" && p.State is "Pending" or "RestoredUnconfirmed")
        {
            if (!p.Restored)
                await Execute(c,t,"UPDATE dbo.Accounts SET Posted=Posted-@n,Reserved=Reserved-@n WHERE Id=@source",ct,("@n",amount),("@source",p.FromId));
            await Execute(c,t,"UPDATE dbo.Accounts SET Posted=Posted+@n WHERE Id=@recipient",ct,("@n",amount),("@recipient",p.ToId));
            await Post(c,t,p.Id,"Settlement",p.Restored?"LateSettlementReview":sourceDeposit,sourceCash,amount,ct);
            await Post(c,t,p.Id,"Incoming",recipientCash,recipientDeposit,amount,ct);
            await SetState(c,t,p.Id,"Settled",ct);
        }
        if (report.State=="Returned")
        {
            if (!p.Restored)
                await Execute(c,t,"UPDATE dbo.Accounts SET Posted=Posted+@n WHERE Id=@source",ct,("@n",amount),("@source",p.FromId));
            var reclaimed = await Execute(c,t,
                "UPDATE dbo.Accounts SET Posted=Posted-@n WHERE Id=@recipient AND Posted-Reserved>=@n",
                ct,("@n",amount),("@recipient",p.ToId));
            // The rail return still happened if the recipient already spent or reserved the funds.
            // Book that exception explicitly instead of creating an overdraft or losing the return.
            await Post(c,t,p.Id,"ReturnCredit",sourceCash,p.Restored?"LateSettlementReview":sourceDeposit,amount,ct);
            await Post(c,t,p.Id,"ReturnDebit",reclaimed==1?recipientDeposit:"ReturnRecoveryReview",recipientCash,amount,ct);
            await SetState(c,t,p.Id,"Returned",ct);
        }
        if (report.State=="Rejected" && p.State is "Pending" or "RestoredUnconfirmed")
        {
            if (!p.Restored)
                await Execute(c,t,"UPDATE dbo.Accounts SET Reserved=Reserved-@n WHERE Id=@source",ct,("@n",amount),("@source",p.FromId));
            await SetState(c,t,p.Id,"Rejected",ct);
        }
        return 1;
    },ct);

    private static Task<int> Post(SqlConnection c, SqlTransaction t, Guid id, string kind, string debit, string credit,
        long n, CancellationToken ct) => Execute(c,t,
        "INSERT dbo.Journal(TransferId,Kind,Debit,Credit,Amount) VALUES(@id,@kind,@debit,@credit,@n)",ct,
        ("@id",id),("@kind",kind),("@debit",debit),("@credit",credit),("@n",n));

    private static Task<int> SetState(SqlConnection c, SqlTransaction t, Guid id, string state, CancellationToken ct) =>
        Execute(c,t,"UPDATE dbo.Transfers SET State=@s WHERE Id=@id; UPDATE dbo.Outbox SET State='Final' WHERE TransferId=@id;",
            ct,("@id",id),("@s",state));
}
