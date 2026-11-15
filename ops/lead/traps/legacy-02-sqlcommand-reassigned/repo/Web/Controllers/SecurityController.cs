using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("security")]
public class SecurityController : Controller {
  private readonly SecurityCleaner _cleaner = new SecurityCleaner("Server=.;Database=AppDb;Trusted_Connection=True;");
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("clean")] public IActionResult Clean() {
    _cleaner.CleanupSession("s123");
    return Ok();
  }
}