using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("payment")]
public class PaymentController : Controller {
  private readonly PaymentRepository _repo;
  public PaymentController(PaymentRepository repo) { _repo = repo; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("pay")] public IActionResult Pay() { _repo.Process(1, 100); return Ok(); }
}