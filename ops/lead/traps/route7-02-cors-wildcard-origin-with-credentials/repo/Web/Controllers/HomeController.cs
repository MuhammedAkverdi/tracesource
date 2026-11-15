using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

[Route("Home")]
public class HomeController : Controller
{
    [HttpGet("Index")]
    public IActionResult Index() => View();
}
