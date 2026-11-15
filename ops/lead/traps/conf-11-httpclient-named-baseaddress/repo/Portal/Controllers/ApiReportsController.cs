using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("api/reports")]
public class ApiReportsController : Controller {
  [HttpGet("daily")] public IActionResult Daily() => Ok();
}