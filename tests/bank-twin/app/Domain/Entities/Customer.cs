using System.ComponentModel.DataAnnotations.Schema;

namespace BankTwin.Domain.Entities;

[Table("Customers")]
public sealed class Customer
{
    public int CustomerId { get; set; }
    public string CustomerNumber { get; set; } = string.Empty;
    public string FullName { get; set; } = string.Empty;
    public string Segment { get; set; } = "Bireysel";
    public string City { get; set; } = string.Empty;
    public DateTime JoinedAt { get; set; }
}
