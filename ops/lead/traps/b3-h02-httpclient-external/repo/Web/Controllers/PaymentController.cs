using Microsoft.AspNetCore.Mvc;
using System.Net.Http;
using System.Threading.Tasks;
namespace Web;
[Route("payment")]
public class PaymentController : Controller {
  private readonly HttpClient _client;
  public PaymentController(HttpClient client) { _client = client; }
  [HttpGet("")] public object Index() => View();
  [HttpGet("checkout")] public async Task<object> Checkout() {
    await _client.GetAsync("https://external-bank-gateway.com/api/orders");
    return Ok();
  }
}