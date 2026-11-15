using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("health-ui")]
public class HealthUiController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
}