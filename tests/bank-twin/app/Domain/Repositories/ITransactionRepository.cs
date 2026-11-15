using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;

namespace BankTwin.Domain.Repositories;

public interface ITransactionRepository
{
    Task<PagedResult<Transaction>> GetByAccountAsync(int accountId, string? direction, int page, int pageSize, CancellationToken cancellationToken);
}
