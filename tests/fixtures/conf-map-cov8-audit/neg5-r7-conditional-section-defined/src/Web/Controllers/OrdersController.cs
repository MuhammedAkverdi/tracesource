using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("orders")]
public class OrdersController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("/api/orders/load")] public IActionResult Load() => Ok();
}