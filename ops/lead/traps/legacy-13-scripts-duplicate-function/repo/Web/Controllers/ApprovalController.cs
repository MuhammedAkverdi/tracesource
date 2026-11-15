using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class ApprovalController : Controller {
  [HttpGet("/approval")] public IActionResult Index() => View();
  [HttpPost("/api/tasks/approve")] public IActionResult ApproveTask() => Ok("approved");
  [HttpPost("/api/tasks/reject")] public IActionResult RejectTask() => Ok("rejected");
}