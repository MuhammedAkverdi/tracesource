using Microsoft.AspNetCore.Mvc;

namespace App.Controllers;

[Route("Dock")]
public class DockController : Controller
{
    [HttpGet("Index")]
    public object Index() => View();

    [HttpGet("Other")]
    public object Other() => View("Other");

    [HttpGet("Result")]
    public object Result() => Ok();
}
