using Microsoft.AspNetCore.Mvc;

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
