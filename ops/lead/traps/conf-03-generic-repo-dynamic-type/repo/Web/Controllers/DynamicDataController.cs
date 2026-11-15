using Data;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("dynamic-data")]
public class DynamicDataController : Controller {
  private readonly IGenericRepository<object> _repo;
  public DynamicDataController(IGenericRepository<object> repo) { _repo = repo; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("save")] public IActionResult Save() {
    dynamic payload = new { Value = 123 };
    _repo.Save(payload);
    return Ok();
  }
}