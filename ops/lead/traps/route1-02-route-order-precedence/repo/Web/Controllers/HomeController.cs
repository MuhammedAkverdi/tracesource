using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class HomeController : Controller {
    [HttpGet("/home")]
    public IActionResult Index() => View();

    [HttpGet("items/{slug}", Order = 1)]
    public IActionResult BySlug(string slug) => Ok("slug");

    [HttpGet("items/{id:int}", Order = 2)]
    public IActionResult ById(int id) => Ok("id");
}
