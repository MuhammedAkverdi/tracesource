using Microsoft.AspNetCore.Mvc;

public class HomeController : Controller
{
    [HttpGet("/Home/Index")]
    public IActionResult Index() => View();
}
