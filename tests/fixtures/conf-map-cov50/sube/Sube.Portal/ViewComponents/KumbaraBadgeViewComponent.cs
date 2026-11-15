using Microsoft.AspNetCore.Mvc;
namespace Sube.Portal.ViewComponents;
public class KumbaraBadgeViewComponent : ViewComponent
{
    public async Task<IViewComponentResult> InvokeAsync()
    {
        await Task.CompletedTask;
        return View();
    }
}
