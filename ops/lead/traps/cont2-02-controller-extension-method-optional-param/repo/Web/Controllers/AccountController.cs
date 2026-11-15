using Microsoft.AspNetCore.Mvc;
using Web.Extensions;

namespace Web.Controllers {
    [Route("Account")]
    public class AccountController : Controller {
        [HttpGet]
        public IActionResult Index() => View();

        [HttpPost("Submit")]
        public IActionResult Submit() {
            return this.RedirectWithAudit("Dashboard");
        }
    }
}
