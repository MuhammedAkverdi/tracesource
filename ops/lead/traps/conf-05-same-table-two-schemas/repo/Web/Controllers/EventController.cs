using Domain;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("events")]
public class EventController : Controller {
  private readonly RawEventLogger _logger = new RawEventLogger("Server=.;Database=App;Trusted_Connection=True;");
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("fire")] public IActionResult Fire() {
    _logger.LogEvent("Security or Billing event");
    return Ok();
  }
}