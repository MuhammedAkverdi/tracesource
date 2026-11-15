using System.Net.Http.Json;
using Sube.Domain;
namespace Sube.Portal.Clients;
public class HistoryClient
{
    private readonly HttpClient _http;
    public HistoryClient(HttpClient http) { _http = http; }
    public async Task<List<GiseDto>> ReadAsync(CancellationToken ct)
    {
        return await _http.GetFromJsonAsync<List<GiseDto>>("/api/v1/KumbaraEmirleri/history", ct) ?? new();
    }
}
