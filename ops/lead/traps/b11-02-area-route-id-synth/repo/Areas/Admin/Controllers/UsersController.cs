using Microsoft.AspNetCore.Mvc;

namespace Portal.Areas.Admin.Controllers;

[Area("Admin")]
[Route("Admin/[controller]/[action]")]
public class UsersController : Controller
{
    [HttpGet]
    public IActionResult Index() => View();

    [HttpGet]
    public IActionResult Detail(int id) => View();
}
