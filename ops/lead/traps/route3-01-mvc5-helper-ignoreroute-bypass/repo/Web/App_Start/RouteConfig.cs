using System.Web.Mvc;
using System.Web.Routing;

namespace Web {
    public class RouteConfig {
        public static void RegisterRoutes(RouteCollection routes) {
            RegisterIgnores(routes);
            routes.MapRoute(
                name: "Default",
                url: "{controller}/{action}/{id}",
                defaults: new { controller = "Home", action = "Index", id = UrlParameter.Optional }
            );
        }

        public static void RegisterIgnores(RouteCollection routes) {
            routes.IgnoreRoute("admin/{*pathInfo}");
        }
    }
}
