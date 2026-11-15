using Bank.Api.Domain.Entities;
using Bank.Core.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Bank.Api.Data;

public class BankDbContext : BaseDbContext
{
    public DbSet<Customer> Customers => Set<Customer>();
    public DbSet<Account> Accounts => Set<Account>();
    public DbSet<Transaction> Transactions => Set<Transaction>();
    public DbSet<Card> Cards => Set<Card>();
    public DbSet<TransferTemplate> TransferTemplates => Set<TransferTemplate>();

    public BankDbContext(DbContextOptions<BankDbContext> options) : base(options)
    {
    }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.ApplyConfiguration(new CustomerConfiguration());
        modelBuilder.ApplyConfiguration(new AccountConfiguration());
        modelBuilder.ApplyConfiguration(new TransactionConfiguration());
        modelBuilder.ApplyConfiguration(new CardConfiguration());
        modelBuilder.ApplyConfiguration(new TransferTemplateConfiguration());
    }
}

public class CustomerConfiguration : IEntityTypeConfiguration<Customer>
{
    public void Configure(EntityTypeBuilder<Customer> builder)
    {
        builder.ToTable("Customers");
        builder.HasKey(c => c.Id);
    }
}

public class AccountConfiguration : IEntityTypeConfiguration<Account>
{
    public void Configure(EntityTypeBuilder<Account> builder)
    {
        builder.ToTable("Accounts");
        builder.HasKey(a => a.Id);
    }
}

public class TransactionConfiguration : IEntityTypeConfiguration<Transaction>
{
    public void Configure(EntityTypeBuilder<Transaction> builder)
    {
        builder.ToTable("Transactions");
        builder.HasKey(t => t.Id);
    }
}

public class CardConfiguration : IEntityTypeConfiguration<Card>
{
    public void Configure(EntityTypeBuilder<Card> builder)
    {
        builder.ToTable("Cards");
        builder.HasKey(c => c.Id);
    }
}

public class TransferTemplateConfiguration : IEntityTypeConfiguration<TransferTemplate>
{
    public void Configure(EntityTypeBuilder<TransferTemplate> builder)
    {
        builder.ToTable("TransferTemplates");
        builder.HasKey(t => t.Id);
    }
}

public static class DataSeeder
{
    public static void Seed(BankDbContext context)
    {
        if (context.Customers.Any()) return;

        var cust1 = new Customer { Id = 1, FullName = "Ahmet Yılmaz", IdentityNumber = "12345678901", Email = "ahmet.yilmaz@banktwin.local", PhoneNumber = "+90 532 100 0001", CustomerType = "Bireysel", RiskTier = "Low" };
        var cust2 = new Customer { Id = 2, FullName = "Ayşe Demir", IdentityNumber = "23456789012", Email = "ayse.demir@banktwin.local", PhoneNumber = "+90 532 100 0002", CustomerType = "Bireysel", RiskTier = "Standard" };
        var cust3 = new Customer { Id = 3, FullName = "Mehmet Kaya", IdentityNumber = "34567890123", Email = "mehmet.kaya@banktwin.local", PhoneNumber = "+90 532 100 0003", CustomerType = "Ticari", RiskTier = "Medium" };
        context.Customers.AddRange(cust1, cust2, cust3);

        var acc1 = new Account { Id = 1, AccountNumber = "1001-2001", Iban = "TR330006100511122233344401", CustomerId = 1, AccountType = "Vadesiz", Balance = 45750.50m, Currency = "TRY", Status = "Active" };
        var acc2 = new Account { Id = 2, AccountNumber = "1001-2002", Iban = "TR330006100511122233344402", CustomerId = 1, AccountType = "Vadeli", Balance = 150000.00m, Currency = "TRY", Status = "Active" };
        var acc3 = new Account { Id = 3, AccountNumber = "1001-2003", Iban = "TR330006100511122233344403", CustomerId = 1, AccountType = "Yatırım", Balance = 3200.00m, Currency = "USD", Status = "Active" };
        var acc4 = new Account { Id = 4, AccountNumber = "2001-3001", Iban = "TR330006100511122233344404", CustomerId = 2, AccountType = "Vadesiz", Balance = 18400.25m, Currency = "TRY", Status = "Active" };
        var acc5 = new Account { Id = 5, AccountNumber = "3001-4001", Iban = "TR330006100511122233344405", CustomerId = 3, AccountType = "Ticari Vadesiz", Balance = 890450.00m, Currency = "TRY", Status = "Active" };
        context.Accounts.AddRange(acc1, acc2, acc3, acc4, acc5);

        var tx1 = new Transaction { Id = 101, AccountId = 1, TransactionType = "TransferIn", Amount = 12500.00m, Currency = "TRY", Description = "Maaş Ödemesi", ReferenceNumber = "REF-20261001-01", CreatedAt = DateTime.UtcNow.AddDays(-4) };
        var tx2 = new Transaction { Id = 102, AccountId = 1, TransactionType = "TransferOut", Amount = 3500.00m, Currency = "TRY", Description = "Kira Bedeli", ReferenceNumber = "REF-20261002-02", CreatedAt = DateTime.UtcNow.AddDays(-3) };
        var tx3 = new Transaction { Id = 103, AccountId = 1, TransactionType = "Payment", Amount = 450.75m, Currency = "TRY", Description = "Elektrik Faturası", ReferenceNumber = "REF-20261003-03", CreatedAt = DateTime.UtcNow.AddDays(-2) };
        var tx4 = new Transaction { Id = 104, AccountId = 1, TransactionType = "Deposit", Amount = 2000.00m, Currency = "TRY", Description = "ATM Para Yatırma", ReferenceNumber = "REF-20261004-04", CreatedAt = DateTime.UtcNow.AddDays(-1) };
        var tx5 = new Transaction { Id = 105, AccountId = 2, TransactionType = "Deposit", Amount = 50000.00m, Currency = "TRY", Description = "Mevduat Açılışı", ReferenceNumber = "REF-20261001-05", CreatedAt = DateTime.UtcNow.AddDays(-10) };
        var tx6 = new Transaction { Id = 106, AccountId = 4, TransactionType = "TransferOut", Amount = 1200.00m, Currency = "TRY", Description = "Market Alışverişi", ReferenceNumber = "REF-20261004-06", CreatedAt = DateTime.UtcNow.AddDays(-1) };
        context.Transactions.AddRange(tx1, tx2, tx3, tx4, tx5, tx6);

        var c1 = new Card { Id = 1, CustomerId = 1, CardNumber = "5400 **** **** 1001", CardType = "Credit", CardLimit = 50000m, AvailableLimit = 38500m, ExpiryDate = "08/29", Status = "Active" };
        var c2 = new Card { Id = 2, CustomerId = 1, CardNumber = "4500 **** **** 2002", CardType = "Debit", CardLimit = 15000m, AvailableLimit = 15000m, ExpiryDate = "11/27", Status = "Active" };
        var c3 = new Card { Id = 3, CustomerId = 2, CardNumber = "5400 **** **** 3003", CardType = "Credit", CardLimit = 30000m, AvailableLimit = 22100m, ExpiryDate = "03/28", Status = "Active" };
        context.Cards.AddRange(c1, c2, c3);

        var t1 = new TransferTemplate { Id = 1, CustomerId = 1, Title = "Kira", TargetIban = "TR330006100511122233344499", TargetRecipient = "Ev Sahibi Ali", DefaultAmount = 3500m };
        var t2 = new TransferTemplate { Id = 2, CustomerId = 1, Title = "Aidat", TargetIban = "TR330006100511122233344488", TargetRecipient = "Site Yönetimi", DefaultAmount = 750m };
        var t3 = new TransferTemplate { Id = 3, CustomerId = 1, Title = "Kardeşime Harçlık", TargetIban = "TR330006100511122233344477", TargetRecipient = "Can Yılmaz", DefaultAmount = 1000m };
        context.TransferTemplates.AddRange(t1, t2, t3);

        context.SaveChanges();
    }
}
