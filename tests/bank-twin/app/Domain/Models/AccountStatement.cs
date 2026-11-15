namespace BankTwin.Domain.Models;

public sealed class AccountStatement
{
    public int AccountId { get; init; }

    public string AccountNumber { get; init; } = string.Empty;

    public string Currency { get; init; } = "TRY";

    public decimal Balance { get; init; }

    public int TransactionCount { get; init; }

    public decimal TotalIncoming { get; init; }

    public decimal TotalOutgoing { get; init; }

    public DateTime GeneratedAt { get; init; }
}
