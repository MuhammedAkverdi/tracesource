using Microsoft.AspNetCore.Mvc;

namespace CustomerApp.Controllers;

[Route("home")]
public class HomeController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
}
