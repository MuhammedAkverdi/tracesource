using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class ReportController : Controller {
  public IActionResult Export() => Ok("root-export");
}