using System.Net.Http;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("reports-proxy")]
public class ReportProxyController : Controller {
  private readonly IHttpClientFactory _factory;
  public ReportProxyController(IHttpClientFactory factory) { _factory = factory; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("fetch")] public async Task<IActionResult> Fetch() {
    var client = _factory.CreateClient("ReportService");
    await client.GetAsync("daily");
    return Ok();
  }
}