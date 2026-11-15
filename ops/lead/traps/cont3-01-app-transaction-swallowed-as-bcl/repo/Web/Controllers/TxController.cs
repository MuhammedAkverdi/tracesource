using Microsoft.AspNetCore.Mvc;
using Web.Services;

namespace Web.Controllers {
    [Route("Tx")]
    public class TxController : Controller {
        [HttpGet]
        public IActionResult Index() => View();

        [HttpPost("Submit")]
        public IActionResult Submit(bool flag) {
            var tx = flag ? new AppTransaction() : new AppTransaction();
            tx.Commit();
            return Ok();
        }
    }
}
