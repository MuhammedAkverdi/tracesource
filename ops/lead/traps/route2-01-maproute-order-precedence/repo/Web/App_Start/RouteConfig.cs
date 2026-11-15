using System.Web.Mvc;
using System.Web.Routing;

namespace Web {
    public class RouteConfig {
        public static void RegisterRoutes(RouteCollection routes) {
            routes.IgnoreRoute("{resource}.axd/{*pathInfo}");
            routes.MapRoute(
                name: "General",
                url: "shop/{category}",
                defaults: new { controller = "Shop", action = "Category" }
            );
            routes.MapRoute(
                name: "Special",
                url: "shop/special",
                defaults: new { controller = "Shop", action = "Special" }
            );
        }
    }
}
