using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public interface IStoreService {
        object Read();
    }



    public class BrokenStoreService : IStoreService {
        public BrokenStoreService(IStoreService self) {
        }
        public object Read() => "circular";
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