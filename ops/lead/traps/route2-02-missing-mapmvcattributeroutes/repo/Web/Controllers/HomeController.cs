using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

public class HomeController : Controller {
    public IActionResult Index() => View();

    [HttpGet]
    [Route("custom/hello")]
    public IActionResult Hello() => View();
}
