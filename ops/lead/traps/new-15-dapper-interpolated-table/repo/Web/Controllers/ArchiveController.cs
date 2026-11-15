using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("archive")]
public class ArchiveController : Controller {
  private readonly ArchiveRepository _repo;
  public ArchiveController(ArchiveRepository repo) { _repo = repo; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("run")] public IActionResult Run() { _repo.ArchiveOldRecords(); return Ok(); }
}