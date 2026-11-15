namespace Bank.Core.Services;

public interface IAccountSummaryProvider
{
    Task<(decimal TotalTryBalance, int AccountCount)> GetAccountSummaryAsync();
}
