using System.Net.Http.Json;
using Sube.Domain;
namespace Sube.Portal.Clients;
public class KumbaraDetailClient
{
    private readonly HttpClient _http;
    public KumbaraDetailClient(HttpClient http) { _http = http; }
    public async Task<GiseDto?> ReadAsync(int id, CancellationToken ct)
    {
        return await _http.GetFromJsonAsync<GiseDto>($"/api/v1/KumbaraEmirleri/{id}", ct);
    }
}
