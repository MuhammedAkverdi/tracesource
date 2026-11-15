using Microsoft.AspNetCore.Mvc;
namespace Portal.Areas.Admin.Controllers;
[Area("Admin")]
[Route("admin/users")]
public class UsersController : Controller {
  [HttpGet("list")] public IActionResult List() => Ok("admin-list");
}