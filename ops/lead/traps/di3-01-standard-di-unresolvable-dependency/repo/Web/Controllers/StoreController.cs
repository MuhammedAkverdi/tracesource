using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public interface IStoreService {
        object Read();
    }

    public interface IMissingDependency {
        void Execute();
    }

    public class BrokenStoreService : IStoreService {
        public BrokenStoreService(IMissingDependency missing) {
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