using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public class AdminController : Controller {
        public IActionResult CatchAll() => View();
        public IActionResult Dashboard() => View();
    }
}
