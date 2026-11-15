using Microsoft.AspNetCore.Mvc;
namespace HarborWeb;
public class BoardController : Controller {
  [HttpGet("/board")] public object Index() => View();
  [HttpGet("/board/item/{key:int}")] public object Item(int key) => null;
}