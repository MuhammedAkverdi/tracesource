using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("tax")]
public class TaxController : Controller {
  private readonly ITaxService _tax;
  public TaxController(ITaxService tax) { _tax = tax; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("calculate")] public IActionResult Calculate() { _tax.Calculate(); return Ok(); }
}