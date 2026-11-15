using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;
namespace Web.Pages;
public class ManageModel : PageModel {
  public void OnGet() {}
  public IActionResult OnPostCancel() => Page();
}
namespace Web.Controllers;
[Route("archive")]
public class ArchiveController : Controller {
  [HttpPost("")] public IActionResult Archive() => Ok();
}