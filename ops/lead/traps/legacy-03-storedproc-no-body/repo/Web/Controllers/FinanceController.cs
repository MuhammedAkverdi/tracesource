using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("finance")]
public class FinanceController : Controller {
  private readonly FinanceService _svc = new FinanceService("Server=.;Database=AppDb;Trusted_Connection=True;");
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("recalc")] public IActionResult Recalc() {
    _svc.RunMonthlyRecalculation();
    return Ok();
  }
}