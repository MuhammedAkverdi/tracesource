using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

public class HomeController : Controller
{
    [HttpGet("/home")]
    public IActionResult Index() => View();
}
