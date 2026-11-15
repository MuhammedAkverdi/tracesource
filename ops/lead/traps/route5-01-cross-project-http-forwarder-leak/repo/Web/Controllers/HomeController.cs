using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

public class HomeController : Controller {
    [HttpGet("/Home/Index")]
    public IActionResult Index() => View();
}
