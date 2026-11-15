using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class ShadowedUserController : Controller {
  public IActionResult Details() => Ok("shadowed");
}