using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

[ApiController]
public class ApiController : ControllerBase {
    [HttpGet("api/{id:int}")]
    public IActionResult Specific(int id) => Ok("specific");

    [HttpGet("api/{id:int}/{*catchall}")]
    public IActionResult CatchAll(int id, string catchall) => Ok("catchall");
}
