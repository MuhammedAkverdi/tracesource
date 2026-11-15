using BankTwin.Domain.Entities;

namespace BankTwin.Domain.Data;

public sealed class InMemoryDatabase
{
    private readonly Random _random = new(20261005);

    public List<Customer> Customers { get; } = new();

    public List<Account> Accounts { get; } = new();

    public List<Transaction> Transactions { get; } = new();

    public List<Transfer> Transfers { get; } = new();

    public List<TransferTemplate> TransferTemplates { get; } = new();

    public object SyncRoot { get; } = new();

    public InMemoryDatabase()
    {
        SeedCustomers();
        SeedAccounts();
        SeedTransactions();
        SeedTransferTemplates();
    }

    private void SeedCustomers()
    {
        string[] names =
        {
            "Ayşe Yılmaz", "Mehmet Demir", "Elif Kaya", "Mustafa Çelik", "Zeynep Şahin",
            "Emre Aydın", "Fatma Öztürk", "Burak Doğan", "Selin Arslan", "Kerem Koç",
            "Deniz Kurt", "İrem Polat"
        };
        string[] cities =
        {
            "İstanbul", "Ankara", "İzmir", "Bursa", "Antalya", "Konya",
            "İstanbul", "Ankara", "İzmir", "Bursa", "Antalya", "Konya"
        };

        for (var i = 0; i < names.Length; i++)
        {
            Customers.Add(new Customer
            {
                CustomerId = i + 1,
                CustomerNumber = $"C{1000 + i + 1}",
                FullName = names[i],
                Segment = i % 4 == 3 ? "Kurumsal" : "Bireysel",
                City = cities[i],
                JoinedAt = new DateTime(2015 + i % 10, 1 + i % 12, 1 + i % 28)
            });
        }
    }

    private void SeedAccounts()
    {
        var id = 1;
        for (var customerId = 1; customerId <= Customers.Count; customerId++)
        {
            Accounts.Add(new Account
            {
                AccountId = id,
                CustomerId = customerId,
                AccountNumber = $"10{id:0000000000}",
                AccountType = "Vadesiz",
                Currency = "TRY",
                Balance = 1500m * (customerId % 6 + 1) + _random.Next(100, 900),
                Status = customerId == 8 ? "Bloke" : "Active",
                BranchCode = $"BR-{100 + customerId % 7}",
                OpenedAt = new DateTime(2018 + customerId % 8, 2, 15)
            });
            id++;

            var secondType = customerId % 3 == 0 ? "Kredi" : "Vadeli";
            Accounts.Add(new Account
            {
                AccountId = id,
                CustomerId = customerId,
                AccountNumber = $"10{id:0000000000}",
                AccountType = secondType,
                Currency = customerId % 5 == 0 ? "USD" : "TRY",
                Balance = secondType == "Kredi" ? -2500m * (customerId % 4 + 1) : 9000m + customerId * 137m,
                Status = "Active",
                BranchCode = $"BR-{100 + customerId % 7}",
                OpenedAt = new DateTime(2019 + customerId % 6, 7, 3)
            });
            id++;
        }
    }

    private void SeedTransactions()
    {
        var id = 1;
        string[] channels = { "Sube", "Internet", "Mobil", "ATM" };
        string[] incoming = { "Maaş", "Havale - Gelen", "Faiz Ödemesi", "İade" };
        string[] outgoing = { "Market Ödemesi", "Fatura Ödemesi", "Havale - Giden", "Kredi Taksidi" };

        foreach (var account in Accounts)
        {
            for (var i = 0; i < 8; i++)
            {
                var incomingRow = i % 2 == 0;
                Transactions.Add(new Transaction
                {
                    TransactionId = id++,
                    AccountId = account.AccountId,
                    Direction = incomingRow ? "Gelen" : "Giden",
                    Channel = channels[(account.AccountId + i) % channels.Length],
                    Amount = (incomingRow ? 450m : 180m) + ((account.AccountId * 13 + i * 29) % 700),
                    Currency = account.Currency,
                    Counterparty = incomingRow
                        ? incoming[(account.AccountId + i) % incoming.Length]
                        : outgoing[(account.AccountId + i) % outgoing.Length],
                    Description = incomingRow ? "Otomatik gelen işlem" : "Otomatik giden işlem",
                    TransactionDate = new DateTime(2026, 9, 1 + i % 28)
                });
            }
        }
    }

    private void SeedTransferTemplates()
    {
        var templates = new (int CustomerId, string Title, decimal Amount)[]
        {
            (1, "Kira Ödemesi", 9500m),
            (1, "Okul Taksidi", 3200m),
            (2, "Tedarikçi Ödemesi", 12500m),
            (3, "Maaş Gönderimi", 18700m),
            (4, "Abonelik", 240m),
            (5, "Aylık Birikim", 4000m)
        };

        for (var i = 0; i < templates.Length; i++)
        {
            var (customerId, title, amount) = templates[i];
            TransferTemplates.Add(new TransferTemplate
            {
                TemplateId = i + 1,
                CustomerId = customerId,
                Title = title,
                TargetAccountNumber = $"10{12 + i:0000000000}",
                DefaultAmount = amount,
                Currency = "TRY"
            });
        }
    }
}
