using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Web.Services;

namespace Web.Controllers {
    public class StoreController : Controller {
        private readonly IStoreService _store;

        public StoreController([FromKeyedServices("audit")] IStoreService store) {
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
