using Microsoft.AspNetCore.Mvc;
[Route("dock")]
public class DockController : Controller {
    [HttpGet]
    public IActionResult Index() => View();
    [HttpGet("result")]
    public IActionResult Result() => Ok();
}