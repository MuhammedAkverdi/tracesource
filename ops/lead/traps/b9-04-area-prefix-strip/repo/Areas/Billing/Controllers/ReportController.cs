using Microsoft.AspNetCore.Mvc;

namespace Web.Areas.Billing.Controllers;

[Area("Billing")]
[Route("api/v1/[area]/[controller]")]
public class ReportController : Controller {
    [HttpGet("billing/status")]
    public IActionResult Status() => Ok();
}
