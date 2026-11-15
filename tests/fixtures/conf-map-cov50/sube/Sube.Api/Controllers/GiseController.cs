using Sube.Domain;
using Asp.Versioning;
using MediatR;
using Microsoft.AspNetCore.Mvc;
namespace Sube.Api.Controllers.V1;
[ApiVersion("1.0")]
[Route("api/v{version:apiVersion}/[controller]")]
public class KumbaraEmirleriController : global::Sube.Api.Controllers.BaseApiController
{
    private readonly IMediator _mediator;
    private readonly GiseService _service;
    public KumbaraEmirleriController(IMediator mediator, GiseService service) { _mediator = mediator; _service = service; }
    [HttpGet]
    public async Task<List<GiseDto>> Browse(CancellationToken ct)
    {
        return await _mediator.Send(new BrowseQuery(), ct);
    }
    [HttpGet("{id:int}")]
    public async Task<GiseDto?> Detail(int id, CancellationToken ct)
    {
        return await _service.DetailAsync(id, ct);
    }
    [HttpGet("history")]
    public async Task<List<GiseDto>> History(CancellationToken ct)
    {
        return await _service.HistoryAsync(ct);
    }
    [HttpPost]
    public async Task<int> Create(SaveRequest input, CancellationToken ct)
    {
        return await _mediator.Send(new CreateCommand(input), ct);
    }
    [HttpPost("{id:int}/release")]
    public async Task<IActionResult> Release(int id, CancellationToken ct)
    {
        await _service.ChangeAsync(id, "Released", ct);
        return NoContent();
    }
    [HttpPut("{id:int}/status")]
    public async Task<IActionResult> Update(int id, StatusRequest input, CancellationToken ct)
    {
        await _service.ChangeAsync(id, input.Status, ct);
        return NoContent();
    }
    [HttpPost("{id:int}/close")]
    public async Task<IActionResult> Close(int id, CancellationToken ct)
    {
        await _service.ChangeAsync(id, "Closed", ct);
        return NoContent();
    }
}
