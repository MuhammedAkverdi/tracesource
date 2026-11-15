using Domain;
using Microsoft.EntityFrameworkCore;
namespace Persistence;
public class PrimaryDbContext : DbContext {
  public DbSet<LedgerEntry> LedgerEntries { get; set; }
  protected override void OnModelCreating(ModelBuilder modelBuilder) {
    modelBuilder.Entity<LedgerEntry>().ToTable("PrimaryLedger");
  }
}
public class ArchiveDbContext : DbContext {
  public DbSet<LedgerEntry> LedgerEntries { get; set; }
  protected override void OnModelCreating(ModelBuilder modelBuilder) {
    modelBuilder.Entity<LedgerEntry>().ToTable("ArchiveLedger_2023");
  }
}