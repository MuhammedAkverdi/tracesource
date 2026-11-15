using System.ComponentModel.DataAnnotations.Schema;
namespace Data;
[Table("Accounts_Active")]
public partial class AccountEntry {
  public string Title { get; set; }
}