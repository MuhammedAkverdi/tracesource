using Microsoft.AspNetCore.Mvc;
namespace Portal;
[Route("harbor")]
public class HarborController : Controller {
  [HttpGet("")] public object Index() => View();
  [HttpGet("action")] public object Action() => Ok();
}