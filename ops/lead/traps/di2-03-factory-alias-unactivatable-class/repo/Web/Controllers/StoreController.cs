using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public interface IUnregisteredService {
    }

    public interface IStoreService {
        object Read();
    }

    public class OtherStoreService : IStoreService {
        public OtherStoreService(IUnregisteredService missing) {
        }

        public object Read() => "other";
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
