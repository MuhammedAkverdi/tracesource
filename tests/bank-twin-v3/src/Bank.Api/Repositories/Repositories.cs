using Bank.Api.Data;
using Bank.Api.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace Bank.Api.Repositories;

public interface IAccountRepository
{
    Task<List<Account>> GetAllAsync();
    Task<Account?> GetByIdAsync(int id);
    Task<bool> UpdateStatusAsync(int id, string status);
}

public class AccountRepository : IAccountRepository
{
    private readonly BankDbContext _context;

    public AccountRepository(BankDbContext context)
    {
        _context = context;
    }

    public async Task<List<Account>> GetAllAsync()
    {
        return await _context.Accounts.ToListAsync();
    }

    public async Task<Account?> GetByIdAsync(int id)
    {
        return await _context.Accounts.FindAsync(id);
    }

    public async Task<bool> UpdateStatusAsync(int id, string status)
    {
        var account = await _context.Accounts.FindAsync(id);
        if (account == null) return false;
        account.Status = status;
        await _context.SaveChangesAsync();
        return true;
    }
}

public interface ITransactionRepository
{
    Task<List<Transaction>> GetListAsync(string? query, string? type);
    Task<Transaction?> GetByIdAsync(int id);
    Task<List<Transaction>> GetByAccountIdAsync(int accountId);
    Task AddAsync(Transaction transaction);
}

public class TransactionRepository : ITransactionRepository
{
    private readonly BankDbContext _context;

    public TransactionRepository(BankDbContext context)
    {
        _context = context;
    }

    public async Task<List<Transaction>> GetListAsync(string? query, string? type)
    {
        var list = await _context.Transactions.ToListAsync();
        var result = list.AsEnumerable();

        if (!string.IsNullOrWhiteSpace(query))
        {
            result = result.Where(t => t.Description.Contains(query, StringComparison.OrdinalIgnoreCase) ||
                                       t.ReferenceNumber.Contains(query, StringComparison.OrdinalIgnoreCase));
        }

        if (!string.IsNullOrWhiteSpace(type) && type != "ALL")
        {
            result = result.Where(t => string.Equals(t.TransactionType, type, StringComparison.OrdinalIgnoreCase));
        }

        return result.OrderByDescending(t => t.CreatedAt).ToList();
    }

    public async Task<Transaction?> GetByIdAsync(int id)
    {
        return await _context.Transactions.FindAsync(id);
    }

    public async Task<List<Transaction>> GetByAccountIdAsync(int accountId)
    {
        var list = await _context.Transactions.ToListAsync();
        return list.Where(t => t.AccountId == accountId).OrderByDescending(t => t.CreatedAt).ToList();
    }

    public async Task AddAsync(Transaction transaction)
    {
        _context.Transactions.Add(transaction);
        await _context.SaveChangesAsync();
    }
}

public interface ICustomerRepository
{
    Task<List<Customer>> GetAllAsync();
    Task<Customer?> GetByIdAsync(int id);
}

public class CustomerRepository : ICustomerRepository
{
    private readonly BankDbContext _context;

    public CustomerRepository(BankDbContext context)
    {
        _context = context;
    }

    public async Task<List<Customer>> GetAllAsync()
    {
        return await _context.Customers.ToListAsync();
    }

    public async Task<Customer?> GetByIdAsync(int id)
    {
        return await _context.Customers.FindAsync(id);
    }
}

public interface ICardRepository
{
    Task<List<Card>> GetAllAsync();
    Task<Card?> GetByIdAsync(int id);
    Task<bool> UpdateLimitAsync(int id, decimal newLimit);
    Task<bool> FreezeCardAsync(int id);
}

public class CardRepository : ICardRepository
{
    private readonly BankDbContext _context;

    public CardRepository(BankDbContext context)
    {
        _context = context;
    }

    public async Task<List<Card>> GetAllAsync()
    {
        return await _context.Cards.ToListAsync();
    }

    public async Task<Card?> GetByIdAsync(int id)
    {
        return await _context.Cards.FindAsync(id);
    }

    public async Task<bool> UpdateLimitAsync(int id, decimal newLimit)
    {
        var card = await _context.Cards.FindAsync(id);
        if (card == null) return false;
        var diff = newLimit - card.CardLimit;
        card.CardLimit = newLimit;
        card.AvailableLimit += diff;
        await _context.SaveChangesAsync();
        return true;
    }

    public async Task<bool> FreezeCardAsync(int id)
    {
        var card = await _context.Cards.FindAsync(id);
        if (card == null) return false;
        card.Status = card.Status == "Frozen" ? "Active" : "Frozen";
        await _context.SaveChangesAsync();
        return true;
    }
}

public interface ITransferRepository
{
    Task<List<TransferTemplate>> GetTemplatesAsync();
    Task<TransferTemplate?> GetTemplateByIdAsync(int id);
    Task<bool> ExecuteTransferAsync(int sourceAccountId, string targetIban, string targetRecipient, decimal amount, string description);
}

public class TransferRepository : ITransferRepository
{
    private readonly BankDbContext _context;

    public TransferRepository(BankDbContext context)
    {
        _context = context;
    }

    public async Task<List<TransferTemplate>> GetTemplatesAsync()
    {
        return await _context.TransferTemplates.ToListAsync();
    }

    public async Task<TransferTemplate?> GetTemplateByIdAsync(int id)
    {
        return await _context.TransferTemplates.FindAsync(id);
    }

    public async Task<bool> ExecuteTransferAsync(int sourceAccountId, string targetIban, string targetRecipient, decimal amount, string description)
    {
        var account = await _context.Accounts.FindAsync(sourceAccountId);
        if (account == null || account.Balance < amount) return false;

        account.Balance -= amount;

        var tx = new Transaction
        {
            Id = (await _context.Transactions.CountAsync()) + 101,
            AccountId = sourceAccountId,
            TransactionType = "TransferOut",
            Amount = amount,
            Currency = account.Currency,
            Description = $"Havale/EFT: {targetRecipient} - {description}",
            ReferenceNumber = $"TRF-{DateTime.UtcNow:yyyyMMdd}-{sourceAccountId}",
            CreatedAt = DateTime.UtcNow
        };
        _context.Transactions.Add(tx);
        await _context.SaveChangesAsync();
        return true;
    }
}
