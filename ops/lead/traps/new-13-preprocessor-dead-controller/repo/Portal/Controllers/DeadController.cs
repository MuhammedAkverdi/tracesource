using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("home")]
public class HomeController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
}
#if DEBUG
[Route("debug-tools")]
public class DebugToolsController : Controller {
  [HttpGet("purge")] public IActionResult Purge() => Ok();
}
#endif