using Microsoft.AspNetCore.Mvc;

namespace Shared;

public class StatusViewComponent : ViewComponent
{
    public IViewComponentResult Invoke() => Content("shared");
}
