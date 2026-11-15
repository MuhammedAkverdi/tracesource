using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

[Route("[controller]/[action]")]
public class ProductsController : Controller {
    [HttpGet]
    public IActionResult Find(string query) => Ok();
}
