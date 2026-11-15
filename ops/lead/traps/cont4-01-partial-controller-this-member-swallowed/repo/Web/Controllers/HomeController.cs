using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    [Route("Home")]
    public partial class HomeController : Controller {
        [HttpGet]
        public IActionResult Index() => View();

        [HttpGet("Submit")]
        public IActionResult Submit() {
            this.File("doc.pdf");
            return Ok();
        }
    }
}
