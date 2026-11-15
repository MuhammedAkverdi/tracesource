using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;

namespace BankTwin.Models;

public sealed class AccountListViewModel
{
    public PagedResult<Account> Accounts { get; init; } = new(Array.Empty<Account>(), 1, 1, 0);

    public string? SelectedType { get; init; }

    public IReadOnlyList<string> AccountTypes { get; init; } = Array.Empty<string>();
}

public sealed class AccountDetailViewModel
{
    public Account Account { get; init; } = new();

    public Customer? Customer { get; init; }
}

public sealed class TransactionHistoryViewModel
{
    public int AccountId { get; init; }

    public string? Direction { get; init; }

    public PagedResult<Transaction> History { get; init; } = new(Array.Empty<Transaction>(), 1, 1, 0);
}

public sealed class CustomerDetailsViewModel
{
    public Customer Customer { get; init; } = new();

    public IReadOnlyList<Account> Accounts { get; init; } = Array.Empty<Account>();
}

public sealed class TransferPageViewModel
{
    public IReadOnlyList<Account> SourceAccounts { get; init; } = Array.Empty<Account>();

    public TransferCommand Command { get; init; } = new();
}
