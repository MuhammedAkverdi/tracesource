using Microsoft.AspNetCore.Mvc;

namespace App.Controllers;

[Route("Dock")]
public class DockController : Controller
{
    [HttpGet("Index")]
    public IActionResult Index() => View();

    [HttpGet("Result")]
    public IActionResult Result() => Ok();
}
