using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public interface IDepA {}
    public class DepA : IDepA {}
    public interface IDepB {}
    public class DepB : IDepB {}
    public interface IDepC {}
    public class DepC : IDepC {}

    public interface IStoreService {
        object Read();
    }

    public class BrokenStoreService : IStoreService {
        // Two applicable constructors of equal length with distinct type sets: (IDepA, IDepB) and (IDepA, IDepC).
        // In MS.DI, neither is a superset of the other, causing CallSiteFactory to throw InvalidOperationException:
        // "Multiple constructors accepting all given argument types have been found in type 'BrokenStoreService'"
        public BrokenStoreService(IDepA a, IDepB b) {}
        public BrokenStoreService(IDepA a, IDepC c) {}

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
