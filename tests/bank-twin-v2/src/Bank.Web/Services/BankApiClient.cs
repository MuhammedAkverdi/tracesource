using System.Net.Http.Json;
using Bank.Web.Models;

namespace Bank.Web.Services;

public interface IBankApiClient
{
    Task<List<AccountViewModel>> GetAccountsAsync();
    Task<AccountViewModel?> GetAccountByIdAsync(int id);
    Task<bool> UpdateAccountStatusAsync(int id, string status);

    Task<List<TransactionViewModel>> GetTransactionsAsync(string? query = null, string? type = null);
    Task<TransactionViewModel?> GetTransactionByIdAsync(int id);
    Task<List<TransactionViewModel>> GetTransactionsByAccountIdAsync(int accountId);

    Task<List<CardViewModel>> GetCardsAsync();
    Task<CardViewModel?> GetCardByIdAsync(int id);
    Task<bool> UpdateCardLimitAsync(int id, decimal newLimit);
    Task<bool> ToggleFreezeCardAsync(int id);

    Task<List<TransferTemplateViewModel>> GetTransferTemplatesAsync();
    Task<bool> CreateTransferAsync(int sourceAccountId, string targetIban, string targetRecipient, decimal amount, string description);
}

public class BankApiClient : IBankApiClient
{
    private readonly HttpClient _httpClient;
    private readonly ILogger<BankApiClient> _logger;

    public BankApiClient(HttpClient httpClient, ILogger<BankApiClient> logger)
    {
        _httpClient = httpClient;
        _logger = logger;
    }

    public async Task<List<AccountViewModel>> GetAccountsAsync()
    {
        _logger.LogInformation("BankApiClient calling GET /api/accounts");
        var result = await _httpClient.GetFromJsonAsync<List<AccountViewModel>>("/api/accounts");
        return result ?? new List<AccountViewModel>();
    }

    public async Task<AccountViewModel?> GetAccountByIdAsync(int id)
    {
        _logger.LogInformation("BankApiClient calling GET /api/accounts/{Id}", id);
        return await _httpClient.GetFromJsonAsync<AccountViewModel>($"/api/accounts/{id}");
    }

    public async Task<bool> UpdateAccountStatusAsync(int id, string status)
    {
        _logger.LogInformation("BankApiClient calling POST /api/accounts/{Id}/status", id);
        var response = await _httpClient.PostAsJsonAsync($"/api/accounts/{id}/status", new { status });
        return response.IsSuccessStatusCode;
    }

    public async Task<List<TransactionViewModel>> GetTransactionsAsync(string? query = null, string? type = null)
    {
        var url = "/api/transactions";
        var queryParams = new List<string>();
        if (!string.IsNullOrWhiteSpace(query)) queryParams.Add($"q={Uri.EscapeDataString(query)}");
        if (!string.IsNullOrWhiteSpace(type)) queryParams.Add($"type={Uri.EscapeDataString(type)}");
        if (queryParams.Count > 0) url += "?" + string.Join("&", queryParams);

        _logger.LogInformation("BankApiClient calling GET {Url}", url);
        var result = await _httpClient.GetFromJsonAsync<List<TransactionViewModel>>(url);
        return result ?? new List<TransactionViewModel>();
    }

    public async Task<TransactionViewModel?> GetTransactionByIdAsync(int id)
    {
        _logger.LogInformation("BankApiClient calling GET /api/transactions/{Id}", id);
        return await _httpClient.GetFromJsonAsync<TransactionViewModel>($"/api/transactions/{id}");
    }

    public async Task<List<TransactionViewModel>> GetTransactionsByAccountIdAsync(int accountId)
    {
        _logger.LogInformation("BankApiClient calling GET /api/transactions/account/{AccountId}", accountId);
        var result = await _httpClient.GetFromJsonAsync<List<TransactionViewModel>>($"/api/transactions/account/{accountId}");
        return result ?? new List<TransactionViewModel>();
    }

    public async Task<List<CardViewModel>> GetCardsAsync()
    {
        _logger.LogInformation("BankApiClient calling GET /api/cards");
        var result = await _httpClient.GetFromJsonAsync<List<CardViewModel>>("/api/cards");
        return result ?? new List<CardViewModel>();
    }

    public async Task<CardViewModel?> GetCardByIdAsync(int id)
    {
        _logger.LogInformation("BankApiClient calling GET /api/cards/{Id}", id);
        return await _httpClient.GetFromJsonAsync<CardViewModel>($"/api/cards/{id}");
    }

    public async Task<bool> UpdateCardLimitAsync(int id, decimal newLimit)
    {
        _logger.LogInformation("BankApiClient calling POST /api/cards/{Id}/limit", id);
        var response = await _httpClient.PostAsJsonAsync($"/api/cards/{id}/limit", new { newLimit });
        return response.IsSuccessStatusCode;
    }

    public async Task<bool> ToggleFreezeCardAsync(int id)
    {
        _logger.LogInformation("BankApiClient calling POST /api/cards/{Id}/freeze", id);
        var response = await _httpClient.PostAsync($"/api/cards/{id}/freeze", null);
        return response.IsSuccessStatusCode;
    }

    public async Task<List<TransferTemplateViewModel>> GetTransferTemplatesAsync()
    {
        _logger.LogInformation("BankApiClient calling GET /api/transfers/templates");
        var result = await _httpClient.GetFromJsonAsync<List<TransferTemplateViewModel>>("/api/transfers/templates");
        return result ?? new List<TransferTemplateViewModel>();
    }

    public async Task<bool> CreateTransferAsync(int sourceAccountId, string targetIban, string targetRecipient, decimal amount, string description)
    {
        _logger.LogInformation("BankApiClient calling POST /api/transfers");
        var payload = new
        {
            sourceAccountId,
            targetIban,
            targetRecipient,
            amount,
            description
        };
        var response = await _httpClient.PostAsJsonAsync("/api/transfers", payload);
        return response.IsSuccessStatusCode;
    }
}
