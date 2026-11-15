using Microsoft.AspNetCore.Mvc;
using Sube.Portal.Clients;
namespace Sube.Portal.Controllers;
[Area("Kumbara")]
public class InquiriesController : OfficeController
{
    private readonly KumbaraDetailClient _client;
    public InquiriesController(KumbaraDetailClient client) { _client = client; }
    [HttpGet]
    public async Task<IActionResult> Detail(int id, CancellationToken ct)
    {
        return Json(await _client.ReadAsync(id, ct));
    }
}
