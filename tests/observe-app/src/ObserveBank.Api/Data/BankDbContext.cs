using Microsoft.EntityFrameworkCore;

namespace ObserveBank.Api.Data;

public sealed class AccountEntity
{
    public int Id { get; set; }
    public string CustomerNumber { get; set; } = string.Empty;
    public string AccountTitle { get; set; } = string.Empty;
    public decimal Balance { get; set; }
    public string Currency { get; set; } = "TRY";
    public bool IsFrozen { get; set; }
}

public sealed class TransferLedgerEntity
{
    public int Id { get; set; }
    public int FromAccountId { get; set; }
    public int ToAccountId { get; set; }
    public decimal Amount { get; set; }
    public string ReferenceCode { get; set; } = string.Empty;
    public string CreatedAtUtc { get; set; } = string.Empty;
}

public sealed class AuditEventEntity
{
    public int Id { get; set; }
    public int AccountId { get; set; }
    public string EventCode { get; set; } = string.Empty;
    public string Severity { get; set; } = string.Empty;
    public string RecordedAtUtc { get; set; } = string.Empty;
}

public sealed class BankDbContext : DbContext
{
    public BankDbContext(DbContextOptions<BankDbContext> options) : base(options)
    {
    }

    public DbSet<AccountEntity> Accounts => Set<AccountEntity>();
    public DbSet<TransferLedgerEntity> TransferLedgers => Set<TransferLedgerEntity>();
    public DbSet<AuditEventEntity> AuditEvents => Set<AuditEventEntity>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<AccountEntity>().ToTable("Accounts");
        modelBuilder.Entity<TransferLedgerEntity>().ToTable("TransferLedgers");
        modelBuilder.Entity<AuditEventEntity>().ToTable("AuditEvents");
    }
}

public static class BankDbSeeder
{
    public static void EnsureSeeded(BankDbContext db)
    {
        db.Database.EnsureCreated();
        if (db.Accounts.Any())
        {
            return;
        }

        db.Accounts.AddRange(
            new AccountEntity
            {
                Id = 101,
                CustomerNumber = "TR-CUST-101",
                AccountTitle = "Kurumsal Vadesiz TL",
                Balance = 125000.00m,
                Currency = "TRY",
                IsFrozen = false
            },
            new AccountEntity
            {
                Id = 102,
                CustomerNumber = "TR-CUST-102",
                AccountTitle = "Hazine Takas Hesabı",
                Balance = 84000.00m,
                Currency = "TRY",
                IsFrozen = false
            });

        db.TransferLedgers.Add(new TransferLedgerEntity
        {
            FromAccountId = 101,
            ToAccountId = 102,
            Amount = 1500.00m,
            ReferenceCode = "TRX-INIT-001",
            CreatedAtUtc = "2026-11-01T09:00:00Z"
        });

        db.AuditEvents.Add(new AuditEventEntity
        {
            AccountId = 101,
            EventCode = "SEED_INIT",
            Severity = "INFO",
            RecordedAtUtc = "2026-11-01T09:00:00Z"
        });

        db.SaveChanges();
    }
}
