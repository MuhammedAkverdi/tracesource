using Microsoft.AspNetCore.Mvc;
using Web.Data;

[Route("Order")]
public class OrderController : Controller {
    [HttpGet("")]
    public IActionResult Index() => View();

    [HttpPost("Run")]
    public IActionResult Run() {
        var db = DbFactory.Create();
        db.Database.CommitTransaction();
        return Ok();
    }
}
