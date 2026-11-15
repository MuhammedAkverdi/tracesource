using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class InvoiceController : Controller {
  [HttpGet("/invoices")] public IActionResult Index() => View();
  [HttpPost("/invoices/pay")] public IActionResult PayInvoice() => Ok();
}