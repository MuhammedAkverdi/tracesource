using Microsoft.AspNetCore.Mvc;
using Web.WcfProxies;
namespace Web.Controllers;
[Route("loan")]
public class LoanController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("approve")] public IActionResult Approve() {
    var client = new LoanApprovalServiceClient();
    client.ApproveLoanApplication(505);
    return Ok();
  }
}