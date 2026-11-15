using Sube.Domain;
using Refit;
namespace Sube.Portal.Clients;
public interface IGiseApi
{
    [Get("/api/v1/KumbaraEmirleri")]
    Task<List<GiseDto>> BrowseAsync(CancellationToken ct);
    [Get("/api/v1/KumbaraEmirleri/{id}")]
    Task<GiseDto?> DetailAsync(int id, CancellationToken ct);
    [Get("/api/v1/KumbaraEmirleri/history")]
    Task<List<GiseDto>> HistoryAsync(CancellationToken ct);
    [Post("/api/v1/KumbaraEmirleri")]
    Task<int> CreateAsync([Body] SaveRequest input, CancellationToken ct);
    [Post("/api/v1/KumbaraEmirleri/{id}/release")]
    Task ReleaseAsync(int id, CancellationToken ct);
    [Put("/api/v1/KumbaraEmirleri/{id}/status")]
    Task UpdateAsync(int id, [Body] StatusRequest input, CancellationToken ct);
    [Post("/api/v1/KumbaraEmirleri/{id}/close")]
    Task CloseAsync(int id, CancellationToken ct);

    [Post("/api/v1/procedures/{id}")]
    Task ProcedureAsync(int id, CancellationToken ct);
}
