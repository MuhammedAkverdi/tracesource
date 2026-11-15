using BankTwin.Domain.Entities;
using System.Data;
using Microsoft.Data.SqlClient;

namespace BankTwin.Domain.Data;

public sealed class InMemorySqlGateway : ISqlGateway
{
    private readonly InMemoryDatabase _database;

    public InMemorySqlGateway(InMemoryDatabase database)
    {
        _database = database;
    }

    public Task<SqlResultSet> ExecuteReaderAsync(SqlCommand command, CancellationToken cancellationToken = default)
    {
        Validate(command);
        lock (_database.SyncRoot)
        {
            var resultSet = command.CommandText switch
            {
                StoredProcedures.AccountGetPaged => AccountGetPaged(command),
                StoredProcedures.AccountGetById => AccountGetById(command),
                StoredProcedures.AccountGetByCustomer => AccountGetByCustomer(command),
                StoredProcedures.TransactionGetByAccount => TransactionGetByAccount(command),
                StoredProcedures.CustomerSearch => CustomerSearch(command),
                StoredProcedures.CustomerGetById => CustomerGetById(command),
                StoredProcedures.TransferTemplateGetAll => TransferTemplateGetAll(),
                _ => throw Unknown(command)
            };

            return Task.FromResult(resultSet);
        }
    }

    public Task<int> ExecuteNonQueryAsync(SqlCommand command, CancellationToken cancellationToken = default)
    {
        Validate(command);
        lock (_database.SyncRoot)
        {
            var affected = command.CommandText switch
            {
                StoredProcedures.TransferInsert => TransferInsert(command),
                _ => throw Unknown(command)
            };

            return Task.FromResult(affected);
        }
    }

    private static void Validate(SqlCommand command)
    {
        if (command.CommandType != CommandType.StoredProcedure)
        {
            throw new InvalidOperationException(
                $"Beklenmeyen komut türü: {command.CommandType}. Yalnızca stored procedure kabul edilir.");
        }
    }

    private static InvalidOperationException Unknown(SqlCommand command) =>
        new($"Bilinmeyen stored procedure: {command.CommandText}");

    private static object? RawValue(SqlCommand command, string name)
    {
        if (!command.Parameters.Contains(name))
        {
            return null;
        }

        var value = command.Parameters[name].Value;
        return value is DBNull ? null : value;
    }

    private static int IntValue(SqlCommand command, string name, int fallback = 0)
    {
        var value = RawValue(command, name);
        return value is null ? fallback : Convert.ToInt32(value);
    }

    private static decimal DecimalValue(SqlCommand command, string name, decimal fallback = 0m)
    {
        var value = RawValue(command, name);
        return value is null ? fallback : Convert.ToDecimal(value);
    }

    private static string? StringValue(SqlCommand command, string name)
    {
        var value = RawValue(command, name);
        return value is null ? null : Convert.ToString(value);
    }

    private static void SetOutput(SqlCommand command, string name, object value)
    {
        if (command.Parameters.Contains(name))
        {
            command.Parameters[name].Value = value;
        }
    }

    private static Dictionary<string, object?> Row(params (string Column, object? Value)[] cells)
    {
        var row = new Dictionary<string, object?>(StringComparer.Ordinal);
        foreach (var (column, value) in cells)
        {
            row[column] = value;
        }

        return row;
    }

    private static Dictionary<string, object?> AccountRow(Account account) => Row(
        ("AccountId", account.AccountId),
        ("CustomerId", account.CustomerId),
        ("AccountNumber", account.AccountNumber),
        ("AccountType", account.AccountType),
        ("Currency", account.Currency),
        ("Balance", account.Balance),
        ("Status", account.Status),
        ("BranchCode", account.BranchCode),
        ("OpenedAt", account.OpenedAt));

    private static Dictionary<string, object?> TransactionRow(Transaction transaction) => Row(
        ("TransactionId", transaction.TransactionId),
        ("AccountId", transaction.AccountId),
        ("Direction", transaction.Direction),
        ("Channel", transaction.Channel),
        ("Amount", transaction.Amount),
        ("Currency", transaction.Currency),
        ("Counterparty", transaction.Counterparty),
        ("Description", transaction.Description),
        ("TransactionDate", transaction.TransactionDate));

    private static Dictionary<string, object?> CustomerRow(Customer customer) => Row(
        ("CustomerId", customer.CustomerId),
        ("CustomerNumber", customer.CustomerNumber),
        ("FullName", customer.FullName),
        ("Segment", customer.Segment),
        ("City", customer.City),
        ("JoinedAt", customer.JoinedAt));

    private static Dictionary<string, object?> TemplateRow(TransferTemplate template) => Row(
        ("TemplateId", template.TemplateId),
        ("CustomerId", template.CustomerId),
        ("Title", template.Title),
        ("TargetAccountNumber", template.TargetAccountNumber),
        ("DefaultAmount", template.DefaultAmount),
        ("Currency", template.Currency));

    private static SqlResultSet ToResultSet(IEnumerable<Dictionary<string, object?>> rows) =>
        new(rows.Select(row => new SqlRow(row)).ToList());

    private SqlResultSet AccountGetPaged(SqlCommand command)
    {
        var accountType = StringValue(command, "@AccountType");
        var page = Math.Max(1, IntValue(command, "@Page", 1));
        var pageSize = Math.Max(1, IntValue(command, "@PageSize", 10));

        var query = _database.Accounts.AsEnumerable();
        if (!string.IsNullOrEmpty(accountType))
        {
            query = query.Where(account => account.AccountType == accountType);
        }

        var ordered = query.OrderBy(account => account.AccountId).ToList();
        SetOutput(command, "@TotalCount", ordered.Count);

        var rows = ordered
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(AccountRow)
            .ToList();

        return ToResultSet(rows);
    }

    private SqlResultSet AccountGetById(SqlCommand command)
    {
        var accountId = IntValue(command, "@AccountId");
        var account = _database.Accounts.FirstOrDefault(item => item.AccountId == accountId);
        return account is null
            ? SqlResultSet.Empty
            : ToResultSet(new List<Dictionary<string, object?>> { AccountRow(account) });
    }

    private SqlResultSet AccountGetByCustomer(SqlCommand command)
    {
        var customerId = IntValue(command, "@CustomerId");
        var rows = _database.Accounts
            .Where(account => account.CustomerId == customerId)
            .OrderBy(account => account.AccountId)
            .Select(AccountRow)
            .ToList();

        return ToResultSet(rows);
    }

    private SqlResultSet TransactionGetByAccount(SqlCommand command)
    {
        var accountId = IntValue(command, "@AccountId");
        var direction = StringValue(command, "@Direction");
        var page = Math.Max(1, IntValue(command, "@Page", 1));
        var pageSize = Math.Max(1, IntValue(command, "@PageSize", 10));

        var query = _database.Transactions.AsEnumerable();
        if (!string.IsNullOrEmpty(direction))
        {
            query = query.Where(transaction => transaction.Direction == direction);
        }

        var ordered = query
            .Where(transaction => transaction.AccountId == accountId)
            .OrderByDescending(transaction => transaction.TransactionDate)
            .ThenByDescending(transaction => transaction.TransactionId)
            .ToList();

        SetOutput(command, "@TotalCount", ordered.Count);

        var rows = ordered
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(TransactionRow)
            .ToList();

        return ToResultSet(rows);
    }

    private SqlResultSet CustomerSearch(SqlCommand command)
    {
        var term = StringValue(command, "@Query");
        var query = _database.Customers.AsEnumerable();
        if (!string.IsNullOrEmpty(term))
        {
            query = query.Where(customer =>
                Contains(customer.FullName, term) ||
                Contains(customer.CustomerNumber, term) ||
                Contains(customer.City, term));
        }

        var rows = query
            .OrderBy(customer => customer.CustomerId)
            .Select(CustomerRow)
            .ToList();

        return ToResultSet(rows);
    }

    private SqlResultSet CustomerGetById(SqlCommand command)
    {
        var customerId = IntValue(command, "@CustomerId");
        var customer = _database.Customers.FirstOrDefault(item => item.CustomerId == customerId);
        return customer is null
            ? SqlResultSet.Empty
            : ToResultSet(new List<Dictionary<string, object?>> { CustomerRow(customer) });
    }

    private SqlResultSet TransferTemplateGetAll()
    {
        var rows = _database.TransferTemplates
            .OrderBy(template => template.TemplateId)
            .Select(TemplateRow)
            .ToList();

        return ToResultSet(rows);
    }

    private int TransferInsert(SqlCommand command)
    {
        var fromAccountId = IntValue(command, "@FromAccountId");
        var targetAccountNumber = StringValue(command, "@TargetAccountNumber") ?? string.Empty;
        var amount = DecimalValue(command, "@Amount");
        var fee = DecimalValue(command, "@Fee");
        var currency = StringValue(command, "@Currency") ?? "TRY";
        var description = StringValue(command, "@Description") ?? string.Empty;

        var source = _database.Accounts.FirstOrDefault(item => item.AccountId == fromAccountId);
        if (source is null || amount <= 0m)
        {
            return 0;
        }

        var target = _database.Accounts.FirstOrDefault(item => item.AccountNumber == targetAccountNumber);
        source.Balance -= amount + fee;

        var transferId = _database.Transfers.Count + 1;
        var now = DateTime.Now;
        var transfer = new Transfer
        {
            TransferId = transferId,
            FromAccountId = fromAccountId,
            TargetAccountNumber = targetAccountNumber,
            Amount = amount,
            Fee = fee,
            Currency = currency,
            Status = "Completed",
            Reference = $"TRF-{now:yyyyMMdd}-{transferId:0000}",
            Description = description,
            CreatedAt = now
        };
        _database.Transfers.Add(transfer);

        var transactionId = _database.Transactions.Count + 1;
        var sourceOwner = _database.Customers.FirstOrDefault(item => item.CustomerId == source.CustomerId);
        _database.Transactions.Add(new Transaction
        {
            TransactionId = transactionId++,
            AccountId = fromAccountId,
            Direction = "Giden",
            Channel = "Internet",
            Amount = amount + fee,
            Currency = currency,
            Counterparty = target is null
                ? $"EFT - {targetAccountNumber}"
                : $"Havale - {target.AccountNumber}",
            Description = string.IsNullOrEmpty(description) ? "Transfer gönderimi" : description,
            TransactionDate = now
        });

        if (target is not null)
        {
            target.Balance += amount;
            _database.Transactions.Add(new Transaction
            {
                TransactionId = transactionId,
                AccountId = target.AccountId,
                Direction = "Gelen",
                Channel = "Internet",
                Amount = amount,
                Currency = currency,
                Counterparty = sourceOwner is null ? $"Havale - {source.AccountNumber}" : $"Havale - {sourceOwner.FullName}",
                Description = string.IsNullOrEmpty(description) ? "Transfer alımı" : description,
                TransactionDate = now
            });
        }

        SetOutput(command, "@NewTransferId", transferId);
        SetOutput(command, "@Reference", transfer.Reference);
        return 1;
    }

    private static bool Contains(string source, string term) =>
        source.IndexOf(term, StringComparison.OrdinalIgnoreCase) >= 0;
}
