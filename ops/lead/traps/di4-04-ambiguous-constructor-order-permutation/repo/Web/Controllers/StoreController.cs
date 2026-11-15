using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public interface IDepA {}
    public class DepA : IDepA {}
    public interface IDepB {}
    public class DepB : IDepB {}

    public interface IStoreService {
        object Read();
    }

    public class BrokenStoreService : IStoreService {
        // Two applicable constructors with permuted distinct types: (IDepA, IDepB) and (IDepB, IDepA).
        // In MS.DI, CallSiteFactory detects ambiguity and throws InvalidOperationException:
        // "Multiple constructors accepting all given argument types have been found in type 'BrokenStoreService'"
        public BrokenStoreService(IDepA a, IDepB b) {}
        public BrokenStoreService(IDepB b, IDepA a) {}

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
