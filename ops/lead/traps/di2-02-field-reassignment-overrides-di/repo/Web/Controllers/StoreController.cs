using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public interface IStoreService {
        object Read();
    }

    public class DatabaseStoreService : IStoreService {
        public object Read() => "database";
    }

    public class MockStoreService : IStoreService {
        public object Read() => "mock";
    }

    public class StoreController : Controller {
        private IStoreService _store;

        public StoreController(IStoreService store) {
            _store = store;
        }

        [HttpGet]
        public IActionResult Index() => View();

        [HttpPost]
        public IActionResult Fetch() {
            _store = new MockStoreService();
            var data = _store.Read();
            return Ok(data);
        }
    }
}
