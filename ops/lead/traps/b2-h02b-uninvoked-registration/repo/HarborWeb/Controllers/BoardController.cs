using Microsoft.AspNetCore.Mvc;
namespace HarborWeb;
public class BoardController : Controller {
  [HttpGet("/board")] public object Index() => View();
  [HttpGet("/board/action")] public object Action() => null;
}