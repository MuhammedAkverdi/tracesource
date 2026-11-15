using Microsoft.AspNetCore.Mvc;
namespace Portal.Areas.Admin.Controllers;
[Area("Admin")]
[Route("admin/harbor")]
public class HarborController : Controller {
  [HttpGet("")] public object Index() => View();
  [HttpGet("admin-delete")] public object Delete() => Ok();
}