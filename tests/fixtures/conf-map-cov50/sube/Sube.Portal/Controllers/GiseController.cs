using Sube.Domain;
using Sube.Portal.Clients;
using Microsoft.AspNetCore.Mvc;
namespace Sube.Portal.Controllers;
public abstract class OfficeController : Controller { }
[Area("Kumbara")]
[Route("/Kumbara/Gise")]
public class GiseController : OfficeController
{
    private readonly GiseGateway _gateway;
    private readonly IGiseApi _api;
    public GiseController(GiseGateway gateway, IGiseApi api) { _gateway = gateway; _api = api; }
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpGet("list")]
    public async Task<IActionResult> Browse(CancellationToken ct)
    {
        return Json(await _gateway.BrowseAsync(ct));
    }
    [HttpGet("detail/{id:int}")]
    public async Task<IActionResult> Detail(int id, CancellationToken ct)
    {
        return Json(await _gateway.DetailAsync(id, ct));
    }
    [HttpPost("create")]
    public async Task<IActionResult> Create([FromBody] SaveRequest input, CancellationToken ct)
    {
        return Json(await _api.CreateAsync(input, ct));
    }
    [HttpPost("release/{id:int}")]
    public async Task<IActionResult> Release(int id, CancellationToken ct)
    {
        await _api.ReleaseAsync(id, ct); return NoContent();
    }
    [HttpPut("status/{id:int}")]
    public async Task<IActionResult> Update(int id, [FromBody] StatusRequest input, CancellationToken ct)
    {
        await _api.UpdateAsync(id, input, ct); return NoContent();
    }
    [HttpPost("close/{id:int}")]
    public async Task<IActionResult> Close(int id, CancellationToken ct)
    {
        await _api.CloseAsync(id, ct); return NoContent();
    }
    [HttpPost("procedure/{id:int}")]
    public async Task<IActionResult> Procedure(int id, CancellationToken ct)
    {
        await _api.ProcedureAsync(id, ct); return NoContent();
    }
    [HttpGet("history")]
    public async Task<IActionResult> History([FromServices] HistoryClient client, CancellationToken ct)
    {
        return Json(await client.ReadAsync(ct));
    }
}
