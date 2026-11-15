using Microsoft.AspNetCore.Mvc;

namespace Backend.Api.Controllers {
    [ApiController]
    [Route("api/items")]
    public class ItemsController : ControllerBase {
        [HttpPost]
        public IActionResult Create() => Ok(new { id = 1 });
    }
}
