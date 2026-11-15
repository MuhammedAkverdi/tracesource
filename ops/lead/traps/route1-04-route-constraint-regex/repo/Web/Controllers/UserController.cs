using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class UserController : Controller {
  public IActionResult Details(string id) => View();
}
