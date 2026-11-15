using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;
using BankTwin.Domain.Repositories;

namespace BankTwin.Domain.Services;

public sealed class TransactionService : ITransactionService
{
    private const int StatementPageSize = 500;

    private readonly ITransactionRepository _transactionRepository;
    private readonly IAccountService _accountService;

    public TransactionService(ITransactionRepository transactionRepository, IAccountService accountService)
    {
        _transactionRepository = transactionRepository;
        _accountService = accountService;
    }

    public Task<PagedResult<Transaction>> GetHistoryAsync(int accountId, string? direction, int page, int pageSize, CancellationToken cancellationToken)
    {
        var normalizedDirection = string.IsNullOrWhiteSpace(direction) ? null : direction.Trim();
        var safePage = Math.Max(1, page);
        var safePageSize = Math.Clamp(pageSize, 1, 50);
        return _transactionRepository.GetByAccountAsync(accountId, normalizedDirection, safePage, safePageSize, cancellationToken);
    }

    public async Task<AccountStatement?> GetStatementAsync(int accountId, CancellationToken cancellationToken)
    {
        var account = await _accountService.GetAccountAsync(accountId, cancellationToken);
        if (account is null)
        {
            return null;
        }

        var history = await _transactionRepository.GetByAccountAsync(accountId, null, 1, StatementPageSize, cancellationToken);
        var incoming = history.Items
            .Where(transaction => transaction.Direction == "Gelen")
            .Sum(transaction => transaction.Amount);
        var outgoing = history.Items
            .Where(transaction => transaction.Direction == "Giden")
            .Sum(transaction => transaction.Amount);

        return new AccountStatement
        {
            AccountId = account.AccountId,
            AccountNumber = account.AccountNumber,
            Currency = account.Currency,
            Balance = account.Balance,
            TransactionCount = history.TotalCount,
            TotalIncoming = incoming,
            TotalOutgoing = outgoing,
            GeneratedAt = DateTime.Now
        };
    }
}
