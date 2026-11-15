using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("customer")]
public class CustomerController : Controller {
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("rate")] public IActionResult Rate() {
    var dal = CustomerDalFactory.Create();
    dal.UpdateCustomerRating(1, 5);
    return Ok();
  }
}