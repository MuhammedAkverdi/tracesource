using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    [Route("Account")]
    public class AccountController : BaseController {
        [HttpGet]
        public IActionResult Index() => View();

        [HttpPost("Submit")]
        public IActionResult Submit() {
            return RedirectToAction("Dashboard");
        }
    }
}
