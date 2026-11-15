using System.Net.Http;using System.Net.Http.Json;using System.Threading.Tasks;using Microsoft.AspNetCore.Mvc;
namespace Web;
public record ItemDto(int Id);
public interface IRemoteClient { Task<ItemDto> GetItem(); }
public class RemoteClient : IRemoteClient {
  private readonly HttpClient _http;
  public RemoteClient(HttpClient http) { _http = http; }
  public Task<ItemDto> GetItem() => _http.GetFromJsonAsync<ItemDto>("api/items/7");
}
[Route("home")]
public class HomeController : Controller {
  private readonly IRemoteClient _client;
  public HomeController(IRemoteClient client) { _client = client; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("item")] public Task<ItemDto> Item() => _client.GetItem();
}