using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("checkout")]
public class CheckoutController : Controller {
  private readonly OrderProcessor _processor;
  public CheckoutController(OrderProcessor processor) { _processor = processor; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("submit")] public IActionResult Submit() {
    _processor.Process(42);
    return Ok();
  }
}