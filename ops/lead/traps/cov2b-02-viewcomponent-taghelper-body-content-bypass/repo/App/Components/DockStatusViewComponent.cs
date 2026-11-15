using Microsoft.AspNetCore.Mvc;

namespace App.Components;

public class DockStatusViewComponent : ViewComponent
{
    public IViewComponentResult Invoke() => View();
}
