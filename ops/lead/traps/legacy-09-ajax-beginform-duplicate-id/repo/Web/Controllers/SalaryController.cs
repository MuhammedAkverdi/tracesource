using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class SalaryController : Controller {
  [HttpGet("/salaries")] public IActionResult Index() => View();
  [HttpPost("/salaries/pay")] public IActionResult PaySalary() => Ok();
}