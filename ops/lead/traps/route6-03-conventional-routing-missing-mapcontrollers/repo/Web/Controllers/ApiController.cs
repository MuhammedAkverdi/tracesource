using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

[ApiController]
public class ApiController : ControllerBase {
    [HttpGet("api/secret")]
    public IActionResult GetSecret() => Ok("secret");
}
