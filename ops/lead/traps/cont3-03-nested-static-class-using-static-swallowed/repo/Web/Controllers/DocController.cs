using Microsoft.AspNetCore.Mvc;
using static Web.Helpers.Security.Audit;

namespace Web.Controllers {
    [Route("Doc")]
    public class DocController : Controller {
        [HttpGet]
        public IActionResult Index() => View();

        [HttpPost("Submit")]
        public IActionResult Submit() {
            File("test.pdf");
            return Ok();
        }
    }
}
