using Microsoft.AspNetCore.Mvc;

namespace Backend.Api.Controllers;

[ApiController]
public class StatusController : ControllerBase {
    [HttpGet("/api/status")]
    public IActionResult GetStatus() => Ok(new { status = "ok" });
}
