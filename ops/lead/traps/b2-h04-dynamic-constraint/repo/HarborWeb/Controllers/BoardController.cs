using Microsoft.AspNetCore.Mvc;
namespace HarborWeb;
public class BoardModel { public string Key => "letters"; }
public class BoardController : Controller {
  [HttpGet("/board")] public object Index() => View(new BoardModel());
  [HttpGet("/board/item/{key:int}")] public object Item(int key) => null;
}