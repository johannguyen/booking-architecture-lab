public record NewAccount(string? Name, long StartingAmount, string? Bank);
public record Account(string Id, long AccountNumber, string Name, string Bank, long Posted, long Reserved)
{
    public long Available => Posted - Reserved;
}
public record TransferRequest(long Amount, string? Mode, long FromAccount, long ToAccount);
public record CreateResult(Guid Id, bool Replayed, string? Error = null);
public record Transfer(Guid Id, long Amount, string Mode, string State, bool Restored,
    DateTime CreatedAt, DateTime Deadline, string Dispatch,
    string FromId, string ToId, long FromAccount, long ToAccount, string FromBank, string ToBank);
