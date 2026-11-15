using Bank.Core.Services;

namespace Bank.Web.Services;

public class AccountSummaryProvider : IAccountSummaryProvider
{
    private readonly IBankApi _api;

    public AccountSummaryProvider(IBankApi api)
    {
        _api = api;
    }

    public async Task<(decimal TotalTryBalance, int AccountCount)> GetAccountSummaryAsync()
    {
        var accounts = await _api.GetAccountsAsync();
        var total = accounts.Where(a => a.Currency == "TRY").Sum(a => a.Balance);
        return (total, accounts.Count);
    }
}
