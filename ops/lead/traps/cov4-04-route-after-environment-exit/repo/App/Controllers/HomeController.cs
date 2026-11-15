using Microsoft.AspNetCore.Mvc;
namespace App.Controllers;
public class HomeController : Controller {
  public IActionResult Index() => View();
  [HttpPost] public IActionResult Save() => Ok();
}