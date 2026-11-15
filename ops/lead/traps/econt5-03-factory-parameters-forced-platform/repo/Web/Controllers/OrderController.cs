using Microsoft.AspNetCore.Mvc;
using Web.Data;

[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();

    [HttpPost("Run")]
    public IActionResult Run() {
        var w = CmdFactory.Create();
        w.Parameters.AddWithValue("@p", 1);
        return Ok();
    }
}
