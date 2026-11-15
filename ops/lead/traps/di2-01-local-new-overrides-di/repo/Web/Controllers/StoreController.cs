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
        [HttpGet]
        public IActionResult Index() => View();

        [HttpPost]
        public IActionResult Fetch() {
            IStoreService store = new MockStoreService();
            var data = store.Read();
            return Ok(data);
        }
    }
}
