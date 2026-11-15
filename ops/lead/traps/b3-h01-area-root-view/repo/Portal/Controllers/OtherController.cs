using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("harbor")]
public class HarborController : Controller {
  [HttpGet("")] public object Index() => View();
}