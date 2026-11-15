using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

[Route("api/users")]
public class ApiUsersController : Controller
{
    [HttpGet("api/users/active")]
    public IActionResult GetActive() => Ok();
}
