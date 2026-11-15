using Core;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("audit")]
public class AuditController : Controller {
  private readonly IAuditSink _sink;
  public AuditController(IAuditSink sink) { _sink = sink; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("log")] public IActionResult Log() { _sink.Record(); return Ok(); }
}