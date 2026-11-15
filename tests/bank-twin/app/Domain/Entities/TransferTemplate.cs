using System.ComponentModel.DataAnnotations.Schema;

namespace BankTwin.Domain.Entities;

[Table("TransferTemplates")]
public sealed class TransferTemplate
{
    public int TemplateId { get; set; }
    public int CustomerId { get; set; }
    public string Title { get; set; } = string.Empty;
    public string TargetAccountNumber { get; set; } = string.Empty;
    public decimal DefaultAmount { get; set; }
    public string Currency { get; set; } = "TRY";
}
