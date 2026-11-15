using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("users")]
public class UsersController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("list")] public IActionResult List() => Ok("root-list");
}