using Microsoft.AspNetCore.Mvc;

namespace Backend.Api.Controllers {
    [ApiController]
    [Route("api/customers")]
    public class CustomersController : ControllerBase {
        [HttpGet]
        public IActionResult Get() => Ok();
    }
}
