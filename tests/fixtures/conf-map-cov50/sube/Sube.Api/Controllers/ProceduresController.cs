using Sube.Domain;
using Asp.Versioning;
using Microsoft.AspNetCore.Mvc;
namespace Sube.Api.Controllers;
[ApiVersion("1.0")]
[Route("api/v{version:apiVersion}/procedures")]
public class ProceduresController : BaseApiController
{
    private readonly ProcedureService _service;
    public ProceduresController(ProcedureService service) { _service = service; }
    [HttpPost("{id:int}")]
    public async Task<IActionResult> Execute(int id, CancellationToken ct)
    {
        await _service.ExecuteAsync(id, ct); return NoContent();
    }
}
