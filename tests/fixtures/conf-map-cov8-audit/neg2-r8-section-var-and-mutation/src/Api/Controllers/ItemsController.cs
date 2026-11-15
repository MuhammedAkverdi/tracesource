using Microsoft.AspNetCore.Mvc;
namespace Api.Controllers;
[Route("api/items")]
public class ItemsController : ControllerBase {
  [HttpGet("{id:int}")] public object GetById(int id) => null;
}