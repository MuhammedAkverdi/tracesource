using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public interface IStoreService {
        object Read();
    }

    public interface IServiceParamA {
    }
    public interface IServiceParamB {
    }

    public class BrokenStoreService : IStoreService {
        public BrokenStoreService(IServiceParamA a) {
        }
        public BrokenStoreService(IServiceParamB b) {
        }
        public object Read() => "ambiguous";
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