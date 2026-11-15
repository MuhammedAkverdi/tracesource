using Microsoft.AspNetCore.Mvc;

namespace Api.Controllers;

[ApiController]
public class SecretController : ControllerBase
{
    [HttpPost("api/secret")]
    public IActionResult PostSecret() => Ok("secret");
}
