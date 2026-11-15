using Bank.Api.Domain.Entities;
using Bank.Api.Repositories;

namespace Bank.Api.Services;

public interface IAccountService
{
    Task<List<Account>> GetAllAccountsAsync();
    Task<Account?> GetAccountByIdAsync(int id);
    Task<bool> UpdateAccountStatusAsync(int id, string status);
}

public class AccountService : IAccountService
{
    private readonly IAccountRepository _repository;

    public AccountService(IAccountRepository repository)
    {
        _repository = repository;
    }

    public Task<List<Account>> GetAllAccountsAsync() => _repository.GetAllAsync();
    public Task<Account?> GetAccountByIdAsync(int id) => _repository.GetByIdAsync(id);
    public Task<bool> UpdateAccountStatusAsync(int id, string status) => _repository.UpdateStatusAsync(id, status);
}

public interface ITransactionService
{
    Task<List<Transaction>> GetTransactionsAsync(string? query, string? type);
    Task<Transaction?> GetTransactionByIdAsync(int id);
    Task<List<Transaction>> GetByAccountIdAsync(int accountId);
}

public class TransactionService : ITransactionService
{
    private readonly ITransactionRepository _repository;

    public TransactionService(ITransactionRepository repository)
    {
        _repository = repository;
    }

    public Task<List<Transaction>> GetTransactionsAsync(string? query, string? type) => _repository.GetListAsync(query, type);
    public Task<Transaction?> GetTransactionByIdAsync(int id) => _repository.GetByIdAsync(id);
    public Task<List<Transaction>> GetByAccountIdAsync(int accountId) => _repository.GetByAccountIdAsync(accountId);
}

public interface ICustomerService
{
    Task<List<Customer>> GetAllCustomersAsync();
    Task<Customer?> GetCustomerByIdAsync(int id);
}

public class CustomerService : ICustomerService
{
    private readonly ICustomerRepository _repository;

    public CustomerService(ICustomerRepository repository)
    {
        _repository = repository;
    }

    public Task<List<Customer>> GetAllCustomersAsync() => _repository.GetAllAsync();
    public Task<Customer?> GetCustomerByIdAsync(int id) => _repository.GetByIdAsync(id);
}

public interface ICardService
{
    Task<List<Card>> GetAllCardsAsync();
    Task<Card?> GetCardByIdAsync(int id);
    Task<bool> UpdateCardLimitAsync(int id, decimal newLimit);
    Task<bool> ToggleFreezeCardAsync(int id);
}

public class CardService : ICardService
{
    private readonly ICardRepository _repository;

    public CardService(ICardRepository repository)
    {
        _repository = repository;
    }

    public Task<List<Card>> GetAllCardsAsync() => _repository.GetAllAsync();
    public Task<Card?> GetCardByIdAsync(int id) => _repository.GetByIdAsync(id);
    public Task<bool> UpdateCardLimitAsync(int id, decimal newLimit) => _repository.UpdateLimitAsync(id, newLimit);
    public Task<bool> ToggleFreezeCardAsync(int id) => _repository.FreezeCardAsync(id);
}

public interface ITransferService
{
    Task<List<TransferTemplate>> GetTemplatesAsync();
    Task<TransferTemplate?> GetTemplateByIdAsync(int id);
    Task<bool> ProcessTransferAsync(int sourceAccountId, string targetIban, string targetRecipient, decimal amount, string description);
}

public class TransferService : ITransferService
{
    private readonly ITransferRepository _repository;

    public TransferService(ITransferRepository repository)
    {
        _repository = repository;
    }

    public Task<List<TransferTemplate>> GetTemplatesAsync() => _repository.GetTemplatesAsync();
    public Task<TransferTemplate?> GetTemplateByIdAsync(int id) => _repository.GetTemplateByIdAsync(id);
    public Task<bool> ProcessTransferAsync(int sourceAccountId, string targetIban, string targetRecipient, decimal amount, string description) =>
        _repository.ExecuteTransferAsync(sourceAccountId, targetIban, targetRecipient, amount, description);
}
