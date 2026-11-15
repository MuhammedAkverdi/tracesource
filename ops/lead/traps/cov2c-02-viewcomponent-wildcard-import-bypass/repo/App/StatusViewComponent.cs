using Microsoft.AspNetCore.Mvc;

namespace App;

public class StatusViewComponent : ViewComponent
{
    public IViewComponentResult Invoke() => View();
}
