using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;
using BankTwin.Domain.Repositories;

namespace BankTwin.Domain.Services;

public sealed class AccountService : IAccountService
{
    private readonly IAccountRepository _accountRepository;

    public AccountService(IAccountRepository accountRepository)
    {
        _accountRepository = accountRepository;
    }

    public Task<PagedResult<Account>> GetAccountsPageAsync(string? accountType, int page, int pageSize, CancellationToken cancellationToken)
    {
        var normalizedType = string.IsNullOrWhiteSpace(accountType) ? null : accountType.Trim();
        var safePage = Math.Max(1, page);
        var safePageSize = Math.Clamp(pageSize, 1, 50);
        return _accountRepository.GetPagedAsync(normalizedType, safePage, safePageSize, cancellationToken);
    }

    public Task<Account?> GetAccountAsync(int accountId, CancellationToken cancellationToken) =>
        _accountRepository.GetAsync(accountId, cancellationToken);

    public Task<IReadOnlyList<Account>> GetAccountsByCustomerAsync(int customerId, CancellationToken cancellationToken) =>
        _accountRepository.GetByCustomerAsync(customerId, cancellationToken);
}
