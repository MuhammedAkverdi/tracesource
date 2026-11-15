using Microsoft.AspNetCore.Mvc;

namespace App.Components;

public class StatusViewComponent : ViewComponent
{
    public IViewComponentResult Invoke() => Content("local");
}
