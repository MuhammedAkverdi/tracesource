using Microsoft.AspNetCore.Mvc;

namespace AdminApp.Controllers;

[Route("admin/dashboard")]
public class DashboardController : Controller {
  [HttpGet("")] public IActionResult Index() => Ok();
}
