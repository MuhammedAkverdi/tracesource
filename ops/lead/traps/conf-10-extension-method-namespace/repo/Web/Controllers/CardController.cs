using ModuleA; // Only ModuleA is imported; ModuleB is NOT imported
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("card")]
public class CardController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("refresh")] public IActionResult Refresh() {
    var card = new UserCard();
    card.RefreshCard();
    return Ok();
  }
}