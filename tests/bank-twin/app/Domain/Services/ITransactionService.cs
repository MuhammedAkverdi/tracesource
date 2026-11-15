using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;

namespace BankTwin.Domain.Services;

public interface ITransactionService
{
    Task<PagedResult<Transaction>> GetHistoryAsync(int accountId, string? direction, int page, int pageSize, CancellationToken cancellationToken);

    Task<AccountStatement?> GetStatementAsync(int accountId, CancellationToken cancellationToken);
}
