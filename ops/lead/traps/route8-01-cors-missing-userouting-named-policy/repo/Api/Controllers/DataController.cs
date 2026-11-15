using Microsoft.AspNetCore.Cors;
using Microsoft.AspNetCore.Mvc;

[ApiController]
[Route("api/[controller]")]
[EnableCors("Custom")]
public class DataController : ControllerBase
{
    [HttpPost]
    public IActionResult PostData([FromBody] object body)
    {
        return Ok(new { success = true });
    }
}
