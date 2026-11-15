using Microsoft.AspNetCore.Mvc;

namespace App.Controllers;

public class DockController : Controller
{
    public IActionResult Index() => View();

    [HttpGet("/result/{id}")]
    public IActionResult Result(int id) => Ok();
}
