using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

public class DeadController : Controller {
    public IActionResult TestAction() => Ok("dead");
}
