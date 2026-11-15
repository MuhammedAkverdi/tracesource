using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("account/settings")]
public class AccountController : Controller {
  [HttpGet("")] public IActionResult Settings() => View();
}
[Route("home")]
public class HomeController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
}