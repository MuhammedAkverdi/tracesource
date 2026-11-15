using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("reports")]
public class ReportController : Controller {
  private readonly ReportRepository _repo;
  public ReportController(ReportRepository repo) { _repo = repo; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("run")] public IActionResult Run() { _repo.RunReport("DynamicLogs"); return Ok(); }
}