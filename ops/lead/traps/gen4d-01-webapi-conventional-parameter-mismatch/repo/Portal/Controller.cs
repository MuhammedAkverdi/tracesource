using Microsoft.AspNetCore.Mvc;

[Route("harbor")]
public class HarborController : Controller
{
    [HttpGet]
    public IActionResult Index() => View();
}
