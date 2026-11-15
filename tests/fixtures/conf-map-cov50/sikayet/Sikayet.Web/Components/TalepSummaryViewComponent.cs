using Microsoft.AspNetCore.Mvc;
namespace Sikayet.Web.Components;
public sealed class TalepSummaryViewComponent(ITaleplerClient client) : ViewComponent
{
    public async Task<IViewComponentResult> InvokeAsync()
        => View(await client.Active());
}
