using System.ComponentModel.DataAnnotations.Schema;

namespace BankTwin.Domain.Entities;

[Table("Transactions")]
public sealed class Transaction
{
    public int TransactionId { get; set; }
    public int AccountId { get; set; }
    public string Direction { get; set; } = "Giden";
    public string Channel { get; set; } = "Sube";
    public decimal Amount { get; set; }
    public string Currency { get; set; } = "TRY";
    public string Counterparty { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public DateTime TransactionDate { get; set; }
}
