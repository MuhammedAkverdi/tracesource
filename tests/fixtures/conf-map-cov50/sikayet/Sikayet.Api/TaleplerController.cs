using Asp.Versioning;
using Sikayet.Application;
using MediatR;
using Microsoft.AspNetCore.Mvc;
namespace Sikayet.Api;

[ApiController]
public abstract class OperationsApiController : ControllerBase { }
[ApiVersion("1.0")]
[Route("api/v{version:apiVersion}/talepler")]
public sealed class TaleplerController(ISender sender, ITalepRepository repo) : OperationsApiController
{
    [HttpGet("{id:int}")]
    public Task<IReadOnlyList<TalepDto>> Detail(int id, CancellationToken ct)
        => sender.Send(new ReadTalepler(id), ct);
    [HttpGet("active")]
    public Task<IReadOnlyList<TalepDto>> Active(CancellationToken ct)
        => sender.Send(new ReadTalepler(null), ct);
    [HttpGet("{id:int}/attachments")]
    public Task<IEnumerable<string>> Attachments(int id)
        => repo.AttachmentsAsync(id);
    [HttpPost("{id:int}/create")]
    public Task<int> Create(int id, CancellationToken ct)
        => sender.Send(new ChangeTalep(id, "Active"), ct);
    [HttpPost("{id:int}/approve")]
    public Task<int> Approve(int id, CancellationToken ct)
        => sender.Send(new ChangeTalep(id, "Approved"), ct);
    [HttpPost("{id:int}/reject")]
    public Task<int> Reject(int id, CancellationToken ct)
        => sender.Send(new ChangeTalep(id, "Rejected"), ct);
    [HttpPost("{id:int}/escalate")]
    public Task<int> Escalate(int id, CancellationToken ct)
        => sender.Send(new EscalateTalep(id), ct);
}
