using Microsoft.AspNetCore.Mvc;

namespace Api.Controllers;

[ApiController]
public class DataController : ControllerBase
{
    [HttpPost("api/data")]
    public IActionResult PostData() => Ok("posted");
}
