using Microsoft.AspNetCore.Mvc;

namespace App.Controllers;

public class DockController : Controller
{
    public IActionResult Index() => View();

    [HttpGet("/result")]
    public IActionResult Result() => Ok();
}
