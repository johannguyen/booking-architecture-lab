public record RailOrder(long Amount, string Mode, string FromBank, string ToBank);
public record RailReport(Guid Id, long Amount, string State, string FromBank, string ToBank);
static class LabScenarios
{
    public static bool IsValid(long amount, string? mode) =>
        amount is > 0 and <= 100_000_000 && mode is "normal" or "late" or "reject";
    public static bool IsBank(string? bank) => bank is "A" or "B";
}
