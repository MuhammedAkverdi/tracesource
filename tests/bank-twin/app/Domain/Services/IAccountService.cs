using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;

namespace BankTwin.Domain.Services;

public interface IAccountService
{
    Task<PagedResult<Account>> GetAccountsPageAsync(string? accountType, int page, int pageSize, CancellationToken cancellationToken);

    Task<Account?> GetAccountAsync(int accountId, CancellationToken cancellationToken);

    Task<IReadOnlyList<Account>> GetAccountsByCustomerAsync(int customerId, CancellationToken cancellationToken);
}
