using Microsoft.AspNetCore.Mvc;
namespace Portal.Areas.Admin.Controllers;
[Area("Admin")]
[Route("admin/harbor")]
public class HarborController : Controller {
  [HttpGet("dashboard")] public object Dashboard() => Ok();
}
namespace Portal.Controllers;
[Route("home")]
public class HomeController : Controller {
  [HttpGet("")] public object Index() => View();
}