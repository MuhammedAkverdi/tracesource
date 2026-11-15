using Microsoft.EntityFrameworkCore;
namespace Data;
public class AccountContext : DbContext {
  public DbSet<AccountEntry> Accounts { get; set; }
}