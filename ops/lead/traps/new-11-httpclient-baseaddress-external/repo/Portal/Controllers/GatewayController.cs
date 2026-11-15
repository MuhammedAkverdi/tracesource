using Microsoft.AspNetCore.Mvc;
using System.Net.Http;
using System.Threading.Tasks;
namespace Portal.Controllers;
[Route("gateway")]
public class GatewayController : Controller {
  private readonly IHttpClientFactory _factory;
  public GatewayController(IHttpClientFactory factory) { _factory = factory; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("dispatch")] public async Task<IActionResult> Dispatch() {
    var client = _factory.CreateClient("ExternalGateway");
    await client.GetAsync("invoices");
    return Ok();
  }
}
[Route("v1/invoices")]
public class InvoicesController : Controller {
  [HttpGet] public IActionResult GetInvoices() => Ok("internal");
}