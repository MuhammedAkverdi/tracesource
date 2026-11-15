using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

[Route("documents")]
public class DocumentsController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpPost("save")] public IActionResult Save() => Ok();
  [HttpPost("delete")] public IActionResult Delete() => Ok();
}
