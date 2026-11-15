using Microsoft.AspNetCore.Mvc;

namespace Backend.Api.Controllers;

[ApiController]
public class StatusController : ControllerBase {
    [HttpGet("/status")]
    public IActionResult GetStatus() => Ok(new { status = "active" });
}
