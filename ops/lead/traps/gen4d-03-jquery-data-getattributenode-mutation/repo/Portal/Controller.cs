using Microsoft.AspNetCore.Mvc;

[Route("harbor")]
public class HarborController : Controller
{
    [HttpGet]
    public IActionResult Index() => View();

    [HttpPost("initial")]
    public IActionResult Initial() => Ok();

    [HttpPost("mutated")]
    public IActionResult Mutated() => Ok();
}
