using System.Net.Http.Json;

namespace ObserveBank.Web.Services;

public interface IBankGatewayClient
{
    Task<string> FetchBalanceJsonAsync(int accountId);
    Task<string> PostTransferJsonAsync(int fromAccountId, int toAccountId, decimal amount);
    Task<string> PostStatementJsonAsync(int accountId);
    Task<string> PostAuditCheckJsonAsync(string mode, int accountId);
}

public sealed class BankGatewayClient : IBankGatewayClient
{
    private readonly HttpClient _httpClient;
    private readonly IConfiguration _configuration;

    public BankGatewayClient(HttpClient httpClient, IConfiguration configuration)
    {
        _httpClient = httpClient;
        _configuration = configuration;
    }

    private string ResolveRoute(string key, string fallback)
    {
        return _configuration[$"BankApi:Routes:{key}"] ?? fallback;
    }

    public async Task<string> FetchBalanceJsonAsync(int accountId)
    {
        var template = ResolveRoute("balance", "/api/bank/accounts/{id}/balance");
        var path = template.Replace("{id}", accountId.ToString(), StringComparison.Ordinal);
        using var response = await _httpClient.GetAsync(path);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsStringAsync();
    }

    public async Task<string> PostTransferJsonAsync(int fromAccountId, int toAccountId, decimal amount)
    {
        var path = ResolveRoute("transfer", "/api/bank/transfers");
        using var response = await _httpClient.PostAsJsonAsync(path, new
        {
            FromAccountId = fromAccountId,
            ToAccountId = toAccountId,
            Amount = amount
        });
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsStringAsync();
    }

    public async Task<string> PostStatementJsonAsync(int accountId)
    {
        var path = ResolveRoute("statement", "/api/bank/statements");
        using var response = await _httpClient.PostAsJsonAsync(path, new
        {
            AccountId = accountId
        });
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsStringAsync();
    }

    public async Task<string> PostAuditCheckJsonAsync(string mode, int accountId)
    {
        var path = ResolveRoute("audit", "/api/bank/audit-check");
        var queryPath = $"{path}?mode={Uri.EscapeDataString(mode)}&accountId={accountId}";
        using var response = await _httpClient.PostAsync(queryPath, content: null);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsStringAsync();
    }
}
