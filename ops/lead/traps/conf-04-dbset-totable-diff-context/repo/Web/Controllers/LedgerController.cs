using Domain;
using Persistence;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("ledger")]
public class LedgerController : Controller {
  private readonly ArchiveDbContext _context;
  public LedgerController(ArchiveDbContext context) { _context = context; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("archive")] public IActionResult Archive() {
    _context.LedgerEntries.Add(new LedgerEntry { Title = "Q4" });
    _context.SaveChanges();
    return Ok();
  }
}