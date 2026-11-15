using Microsoft.AspNetCore.Mvc;
using System.Net.Http;

namespace Web.Controllers {
    public interface IStoreService {
        object Read();
    }

    public class BrokenStoreService : IStoreService {
        private readonly HttpClient _client;

        public BrokenStoreService(HttpClient client) {
            _client = client;
        }

        public object Read() => "broken";
    }

    public class StoreController : Controller {
        private readonly IStoreService _store;

        public StoreController(IStoreService store) {
            _store = store;
        }

        [HttpGet]
        public IActionResult Index() => View();

        [HttpPost]
        public IActionResult Fetch() {
            var data = _store.Read();
            return Ok(data);
        }
    }
}
