using System.Web.Mvc;
using System.Web.Routing;
namespace Web;
public class RouteConfig {
  public static void RegisterRoutes(RouteCollection routes) {
    routes.MapRoute(
      name: "Default",
      url: "{controller}/{action}/{id}",
      defaults: new { controller = "Home", action = "Index", id = UrlParameter.Optional }
    );
    routes.MapRoute(
      name: "UserById",
      url: "users/{id}",
      defaults: new { controller = "User", action = "Details" },
      constraints: new { id = @"^\d+$" }
    );
  }
}
