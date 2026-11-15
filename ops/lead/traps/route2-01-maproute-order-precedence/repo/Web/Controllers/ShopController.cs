using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public class ShopController : Controller {
        public IActionResult Index() => View();
        public IActionResult Category(string category) => View();
        public IActionResult Special() => View();
    }
}
