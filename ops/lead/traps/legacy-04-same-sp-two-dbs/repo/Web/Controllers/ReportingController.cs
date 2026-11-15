using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("reporting")]
public class ReportingController : Controller {
  private readonly ReportingDbManager _reportMgr = new ReportingDbManager("Server=.;Database=ReportDb;");
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("archive")] public IActionResult Archive() {
    _reportMgr.ExecuteArchive();
    return Ok();
  }
}