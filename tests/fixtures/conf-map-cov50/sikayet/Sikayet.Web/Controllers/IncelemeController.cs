using Microsoft.AspNetCore.Mvc;
namespace Sikayet.Web.Controllers;

public abstract class OperationsWebController : Controller { }
[Route("sikayet")]
public sealed class IncelemeController(ITaleplerClient client, AttachmentClient attachments, IRegistrationClient registration) : OperationsWebController
{
    [HttpGet("")]
    public IActionResult Index() => View();
    [HttpGet("detay/{id:int}")]
    public async Task<IActionResult> Detail(int id) => Json(await client.Detail(id));
    [HttpGet("aktif")]
    public async Task<IActionResult> Active() => Json(await client.Active());
    [HttpGet("belgeler/{id:int}")]
    public async Task<IActionResult> Attachments(int id) => Content(await attachments.Read(id), "application/json");
    [HttpGet("ozet")]
    public IActionResult Summary() => View();
    [HttpPost("olustur/{id:int}")]
    public async Task<IActionResult> Create(int id) => Json(await client.Create(id));
    [HttpPost("onay/{id:int}")]
    public async Task<IActionResult> Approve(int id) => Json(await client.Approve(id));
    [HttpPost("ret/{id:int}")]
    public async Task<IActionResult> Reject(int id) => Json(await client.Reject(id));
    [HttpPost("kaydet/{id:int}")]
    public async Task<IActionResult> Register(int id) => Json(await registration.Register(id));
    [HttpPost("ustinceleme/{id:int}")]
    public async Task<IActionResult> Escalate(int id) => Json(await client.Escalate(id));
}
