using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("home")]
public class HomeController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("action")] public IActionResult Action() => Ok();
}