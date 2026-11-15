using Microsoft.AspNetCore.Mvc;

namespace Api.Controllers;

[ApiController]
[Route("api/customers")]
public class CustomersController : ControllerBase {
    [HttpGet]
    public IActionResult Get() => Ok();
}
