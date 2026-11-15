using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("portal")]
public class PortalController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
}