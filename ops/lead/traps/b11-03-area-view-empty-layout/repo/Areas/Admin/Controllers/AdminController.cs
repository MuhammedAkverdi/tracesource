using Microsoft.AspNetCore.Mvc;

namespace Portal.Areas.Admin.Controllers;

[Area("Admin")]
[Route("Admin/[controller]/[action]")]
public class AdminController : Controller
{
    [HttpGet]
    public IActionResult Index() => View();

    [HttpGet]
    public IActionResult Detail() => Ok();
}
