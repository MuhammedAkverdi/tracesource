using Microsoft.AspNetCore.Mvc;
namespace Web.Areas.Management.Controllers;
[Area("Management")]
public class ReportController : Controller {
  public IActionResult Export() => Ok("management-export");
}