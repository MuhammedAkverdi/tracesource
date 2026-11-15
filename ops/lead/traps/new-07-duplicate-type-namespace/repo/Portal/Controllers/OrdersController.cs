using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("orders")]
public class OrdersController : Controller {
  private readonly Portal.Services.V2.OrderService _orderService;
  public OrdersController(Portal.Services.V2.OrderService orderService) {
    _orderService = orderService;
  }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("run")] public IActionResult Run() {
    _orderService.Execute();
    return Ok();
  }
}