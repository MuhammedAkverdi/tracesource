using Microsoft.AspNetCore.Mvc;

namespace Backend.Api.Controllers;

[ApiController]
public class ItemsController : ControllerBase {
    [HttpPost("/api/items")]
    public IActionResult Create() => Ok(new { success = true });
}
