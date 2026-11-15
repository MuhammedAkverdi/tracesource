using System.Web.Routing;
namespace Web;
public class RouteConfig {
  public static void RegisterRoutes(RouteCollection routes) {
    routes.MapRoute(
      name: "FirstPriorityRoute",
      url: "users/{action}",
      defaults: new { controller = "FirstUser", action = "Index" }
    );
    routes.MapRoute(
      name: "ShadowedRoute",
      url: "users/{action}",
      defaults: new { controller = "ShadowedUser", action = "Index" }
    );
  }
}