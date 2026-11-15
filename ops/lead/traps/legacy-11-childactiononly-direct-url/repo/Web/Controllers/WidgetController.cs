using System.Web.Mvc;
namespace Web.Controllers;
public class WidgetController : Controller {
  [ChildActionOnly]
  public ActionResult MiniStatement() {
    return Content("Confidential statement");
  }
}