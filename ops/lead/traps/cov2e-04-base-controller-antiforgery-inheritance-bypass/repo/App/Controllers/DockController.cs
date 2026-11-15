using Microsoft.AspNetCore.Mvc;

[Route("Dock")]
public class DockController : BaseController<int>
{
    [HttpGet("Index")]
    public IActionResult Index() => View();

    [HttpPost("Save")]
    public IActionResult Save() => Ok();
}
