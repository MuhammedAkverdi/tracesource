using System.ComponentModel.DataAnnotations.Schema;

namespace BankTwin.Domain.Entities;

[Table("Transfers")]
public sealed class Transfer
{
    public int TransferId { get; set; }
    public int FromAccountId { get; set; }
    public string TargetAccountNumber { get; set; } = string.Empty;
    public decimal Amount { get; set; }
    public decimal Fee { get; set; }
    public string Currency { get; set; } = "TRY";
    public string Status { get; set; } = "Completed";
    public string Reference { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public DateTime CreatedAt { get; set; }
}
