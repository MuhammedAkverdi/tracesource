using Microsoft.AspNetCore.Mvc;
using Web.Threading;

[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();

    [HttpPost("Run")]
    public IActionResult Run() {
        Task.Factory.StartNew(() => { });
        return Ok();
    }
}
