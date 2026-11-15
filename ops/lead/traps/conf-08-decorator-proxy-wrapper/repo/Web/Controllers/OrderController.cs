using Core;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("orders")]
public class OrderController : Controller {
  private readonly IOrderProcessor _processor;
  public OrderController(IOrderProcessor processor) { _processor = processor; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("process")] public IActionResult Process() {
    _processor.ProcessOrder();
    return Ok();
  }
}