using Microsoft.AspNetCore.Mvc;
using static Web.Helpers.AuditHelper;

namespace Web.Controllers {
    [Route("Doc")]
    public class DocController : Controller {
        [HttpGet]
        public IActionResult Index() => View();

        [HttpPost("Audit")]
        public IActionResult Audit() {
            File("secret_document.pdf");
            return Ok();
        }
    }
}
