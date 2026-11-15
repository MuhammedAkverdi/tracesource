using Microsoft.AspNetCore.Mvc;

namespace App.Controllers;

[Route("Dock")]
public class DockController : Controller
{
    [HttpGet("Index")]
    public object Index() => View();

    [HttpGet("Result/{id}")]
    public object Result(string id) => Ok();
}
