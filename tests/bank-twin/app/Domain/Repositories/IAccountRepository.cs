using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;

namespace BankTwin.Domain.Repositories;

public interface IAccountRepository
{
    Task<PagedResult<Account>> GetPagedAsync(string? accountType, int page, int pageSize, CancellationToken cancellationToken);

    Task<Account?> GetAsync(int accountId, CancellationToken cancellationToken);

    Task<IReadOnlyList<Account>> GetByCustomerAsync(int customerId, CancellationToken cancellationToken);
}
