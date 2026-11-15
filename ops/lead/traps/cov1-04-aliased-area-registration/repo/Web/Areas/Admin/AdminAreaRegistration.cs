using Area = System.Web.Mvc.AreaRegistration;

public class AdminArea : Area
{
    public override string AreaName => "Admin";

    public override void RegisterArea(System.Web.Mvc.AreaRegistrationContext context)
    {
        context.MapRoute(
            "Admin_default",
            "Admin/{controller}/{action}/{id}"
        );
    }
}
