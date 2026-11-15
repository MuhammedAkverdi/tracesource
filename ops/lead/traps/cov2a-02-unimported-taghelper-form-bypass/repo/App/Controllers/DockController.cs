using Microsoft.AspNetCore.Mvc;

namespace App.Controllers;

public class DockController : Controller
{
    public IActionResult Index() => View();

    [HttpPost("/Dock/Result")]
    public IActionResult Result() => Ok();
}
