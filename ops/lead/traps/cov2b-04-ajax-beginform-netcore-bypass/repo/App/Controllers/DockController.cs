using Microsoft.AspNetCore.Mvc;

namespace App.Controllers;

public class DockController : Controller
{
    public IActionResult Index() => View();

    [HttpPost]
    public IActionResult Result() => Ok();
}
