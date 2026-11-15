using System.ComponentModel.DataAnnotations.Schema;
namespace Data;
[Table("Accounts_Historical")]
public partial class AccountEntry {
  public int Id { get; set; }
}