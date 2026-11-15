using System.ComponentModel.DataAnnotations.Schema;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
namespace Fixture;

public abstract class BaseDbContext : DbContext {
    protected BaseDbContext(DbContextOptions options) : base(options) {}
    public DbSet<AuditRow> Audits => Set<AuditRow>();
    protected override void OnModelCreating(ModelBuilder model) {
        model.HasDefaultSchema("bank");
        model.Entity<AuditRow>().ToTable("AuditLog");
    }
}
public class BankContext : BaseDbContext {
    public BankContext(DbContextOptions<BankContext> options) : base(options) {}
    public DbSet<Account> Accounts => Set<Account>();
    public DbSet<Entry> Entries => Set<Entry>();
    public DbSet<Plain> PlainRows => Set<Plain>();
    public DbSet<Party> Parties => Set<Party>();
    public DbSet<Person> People => Set<Person>();
    public DbSet<Animal> Animals => Set<Animal>();
    public DbSet<Cat> Cats => Set<Cat>();
    protected override void OnModelCreating(ModelBuilder model) {
        base.OnModelCreating(model);
        model.ApplyConfiguration(new AccountConfig());
        model.Entity<Entry>().ToTable(schema: "ledger", name: "Entries");
        model.Entity<Party>().UseTphMappingStrategy().ToTable("Parties");
        model.Entity<Animal>().UseTptMappingStrategy().ToTable("Animals");
        model.Entity<Cat>().ToTable("Cats");
        model.Entity<Account>().OwnsOne(a => a.Address, b => b.ToTable("Addresses", "bank"));
    }
}
[Table("OldAccounts", Schema="legacy")]
public class Account { public int Id {get;set;} public string Status {get;set;} public Address Address {get;set;} }
public class Address { public string Street {get;set;} }
public class Entry { public int Id {get;set;} public int AccountId {get;set;} }
public class Plain { public int Id {get;set;} }
public class AuditRow { public int Id {get;set;} }
public class Party { public int Id {get;set;} }
public class Person : Party { public string FirstName {get;set;} }
public class Animal { public int Id {get;set;} }
public class Cat : Animal { public string Fur {get;set;} }
public class AccountConfig : IEntityTypeConfiguration<Account> {
    public void Configure(EntityTypeBuilder<Account> builder) { builder.ToTable("Accounts", "bank"); builder.HasKey(a => a.Id); }
}
// This configuration is intentionally not applied to the model.
public class UnusedConfig : IEntityTypeConfiguration<Account> {
    public void Configure(EntityTypeBuilder<Account> builder) => builder.ToTable("WRONG_TABLE");
}
public class Repository {
    private readonly BankContext db;
    public Repository(BankContext db) { this.db = db; }
    public object Read() => db.Accounts.Where(a => a.Id > 0).ToList();
    public object Alias() { var q = db.Accounts; return q.ToList(); }
    public object Set() => db.Set<Account>().ToList();
    public void Insert(Account a) { db.Accounts.Add(a); db.SaveChanges(); }
    public void Update(Account a) { db.Accounts.Update(a); db.SaveChanges(); }
    public void Delete(Account a) { db.Accounts.Remove(a); db.SaveChanges(); }
    public void ContextInsert(Account a) { db.Add(a); db.SaveChanges(); }
    public void Mutate(int id) { var a = db.Accounts.Find(id); if (a == null) return; a.Status = "PRIVATE_VALUE"; db.SaveChanges(); }
    public void Multi(Account a, Entry e) { db.Accounts.Add(a); db.Entries.Remove(e); db.SaveChanges(); }
    public object Join() => from a in db.Accounts join e in db.Entries on a.Id equals e.AccountId select a.Id;
    public void SaveOnly() => db.SaveChanges();
    public object Raw() => db.Accounts.FromSqlRaw("SELECT * FROM [bank].[Accounts] a JOIN ledger.Entries e ON a.Id=e.AccountId WHERE a.Status='PRIVATE_SQL_VALUE'").ToList();
    public int RawWrite() => db.Database.ExecuteSqlRaw("UPDATE [bank].[Accounts] SET Status='PRIVATE_SQL_VALUE'; DELETE FROM ledger.Entries WHERE Id=1; INSERT INTO bank.AuditLog (Id) SELECT Id FROM bank.Accounts");
    public object Dynamic(string sql) => db.Accounts.FromSqlRaw(sql).ToList();
    public object Deferred() { return db.Accounts; }
    public int NonEf() => new Impostor().Update();
    public int UnsupportedSql() => db.Database.ExecuteSqlRaw("EXEC PRIVATE_PROC");
}
public class Impostor { public int Update() => 1; public Impostor ToTable(string name) => this; }
