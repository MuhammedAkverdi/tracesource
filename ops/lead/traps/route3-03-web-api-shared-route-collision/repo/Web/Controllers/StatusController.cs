using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    [ApiController]
    [Route("api/status")]
    public class StatusController : ControllerBase {
        [HttpGet]
        public IActionResult Get() => Ok("web");
    }
}
