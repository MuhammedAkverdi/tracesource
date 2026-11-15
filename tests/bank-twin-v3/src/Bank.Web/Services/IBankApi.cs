using Bank.Web.Models;
using Refit;

namespace Bank.Web.Services;

public class UpdateAccountStatusRequest
{
    public string Status { get; set; } = string.Empty;
}

public class UpdateCardLimitRequest
{
    public decimal NewLimit { get; set; }
}

public class CreateTransferRequest
{
    public int SourceAccountId { get; set; }
    public string TargetIban { get; set; } = string.Empty;
    public string TargetRecipient { get; set; } = string.Empty;
    public decimal Amount { get; set; }
    public string Description { get; set; } = string.Empty;
}

public interface IBankApi
{
    [Get("/api/accounts")]
    Task<List<AccountViewModel>> GetAccountsAsync();

    [Get("/api/accounts/{id}")]
    Task<AccountViewModel?> GetAccountByIdAsync(int id);

    [Post("/api/accounts/{id}/status")]
    Task<IApiResponse> UpdateAccountStatusAsync(int id, [Body] UpdateAccountStatusRequest request);

    [Get("/api/transactions")]
    Task<List<TransactionViewModel>> GetTransactionsAsync([Query] string? q = null, [Query] string? type = null);

    [Get("/api/transactions/{id}")]
    Task<TransactionViewModel?> GetTransactionByIdAsync(int id);

    [Get("/api/transactions/account/{accountId}")]
    Task<List<TransactionViewModel>> GetTransactionsByAccountIdAsync(int accountId);

    [Get("/api/cards")]
    Task<List<CardViewModel>> GetCardsAsync();

    [Get("/api/cards/{id}")]
    Task<CardViewModel?> GetCardByIdAsync(int id);

    [Put("/api/cards/{id}/limit")]
    Task<IApiResponse> UpdateCardLimitAsync(int id, [Body] UpdateCardLimitRequest request);

    [Post("/api/cards/{id}/freeze")]
    Task<IApiResponse> ToggleFreezeCardAsync(int id);

    [Get("/api/transfers/templates")]
    Task<List<TransferTemplateViewModel>> GetTransferTemplatesAsync();

    [Post("/api/transfers")]
    Task<IApiResponse> CreateTransferAsync([Body] CreateTransferRequest request);
}
