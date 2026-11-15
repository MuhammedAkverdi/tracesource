using Microsoft.AspNetCore.Mvc;
using Portal.Services;
namespace Portal.Controllers;
[Route("audit")]
public class AuditController : Controller {
  private readonly AuditService _audit;
  public AuditController(AuditService audit) { _audit = audit; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("check")] public IActionResult Check() {
    if (false) {
      _audit.WipeAuditLogs();
    }
    return Ok();
  }
}