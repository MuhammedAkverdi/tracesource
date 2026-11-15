using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("audit")]
public class AuditController : Controller {
  private readonly AuditWriter _writer = new AuditWriter("Server=.;Database=AppDb;Trusted_Connection=True;");
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("record")] public IActionResult Record() {
    string table = "Audit_" + System.DateTime.UtcNow.ToString("yyyyMM");
    _writer.LogActivity(table, "User logged in");
    return Ok();
  }
}