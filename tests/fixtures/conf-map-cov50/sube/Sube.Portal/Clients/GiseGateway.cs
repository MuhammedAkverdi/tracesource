using Sube.Domain;
namespace Sube.Portal.Clients;
public class GiseGateway
{
    private readonly IGiseApi _api;
    public GiseGateway(IGiseApi api) { _api = api; }
    public async Task<List<GiseDto>> BrowseAsync(CancellationToken ct)
    {
        return await _api.BrowseAsync(ct);
    }
    public async Task<GiseDto?> DetailAsync(int id, CancellationToken ct)
    {
        return await _api.DetailAsync(id, ct);
    }
}
