using Microsoft.AspNetCore.Mvc;
using Web.Extensions;

namespace Web.Controllers;

[Route("Audit")]
public class AuditController : Controller
{
    [HttpGet("")]
    public IActionResult Index() => View();

    [HttpPost("Record")]
    public IActionResult Record()
    {
        "user_event".SaveAuditRecord();
        return Ok();
    }
}
