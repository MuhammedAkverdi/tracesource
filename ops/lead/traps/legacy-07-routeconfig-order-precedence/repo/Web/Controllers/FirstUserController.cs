using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class FirstUserController : Controller {
  public IActionResult Details() => Ok("first");
}