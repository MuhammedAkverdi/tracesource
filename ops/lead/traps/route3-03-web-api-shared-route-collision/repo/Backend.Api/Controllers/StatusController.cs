using Microsoft.AspNetCore.Mvc;

namespace Backend.Api.Controllers {
    [ApiController]
    [Route("api/status")]
    public class StatusController : ControllerBase {
        [HttpGet]
        public IActionResult Get() => Ok("api");
    }
}
