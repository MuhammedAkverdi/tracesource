using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public interface IScopedService {
        void DoWork();
    }

    public class ScopedService : IScopedService {
        public void DoWork() {}
    }

    public interface IStoreService {
        object Read();
    }

    public class BrokenStoreService : IStoreService {
        private readonly IScopedService _scoped;

        // In MS.DI, Singleton consuming Scoped dependency is a Captive Dependency.
        // WebApplication.CreateBuilder validates scopes and throws InvalidOperationException at startup!
        public BrokenStoreService(IScopedService scoped) {
            _scoped = scoped;
        }

        public object Read() => "captive";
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
