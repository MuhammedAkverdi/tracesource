using Microsoft.AspNetCore.Mvc;
using Web.Services;

namespace Web.Controllers {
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
