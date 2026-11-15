using Microsoft.AspNetCore.Mvc;
using Web.Extensions;

namespace Web.Controllers;

[Route("Order")]
public class OrderController : Controller
{
    [HttpGet("")]
    public IActionResult Index() => View();

    [HttpPost("Run")]
    public IActionResult Run()
    {
        string s = "hello".Trim();
        return Ok();
    }
}
