using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers.Admin;

[Route("admin/security")]
public class AccountController : Controller {
    [HttpGet("account/manage")]
    public IActionResult Manage() => Ok();
}
