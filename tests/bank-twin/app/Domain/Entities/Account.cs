using System.ComponentModel.DataAnnotations.Schema;

namespace BankTwin.Domain.Entities;

[Table("Accounts")]
public sealed class Account
{
    public int AccountId { get; set; }
    public int CustomerId { get; set; }
    public string AccountNumber { get; set; } = string.Empty;
    public string AccountType { get; set; } = "Vadesiz";
    public string Currency { get; set; } = "TRY";
    public decimal Balance { get; set; }
    public string Status { get; set; } = "Active";
    public string BranchCode { get; set; } = "BR-001";
    public DateTime OpenedAt { get; set; }
}
