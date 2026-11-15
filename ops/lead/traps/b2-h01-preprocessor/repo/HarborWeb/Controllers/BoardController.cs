using Microsoft.AspNetCore.Mvc;
namespace HarborWeb;
public class BoardController : Controller {
  [HttpGet("/board")] public object Index() => View();
#if LIVE
  [HttpGet("/live")] public object Selected() => null;
#else
  [HttpGet("/retired")] public object Selected() => null;
#endif
}