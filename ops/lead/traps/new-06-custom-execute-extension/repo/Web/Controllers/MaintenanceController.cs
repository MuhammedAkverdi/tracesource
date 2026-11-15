using Microsoft.AspNetCore.Mvc;
using Domain;
namespace Web.Controllers;
[Route("maintenance")]
public class MaintenanceController : Controller {
  private readonly MaintenanceService _service;
  public MaintenanceController(MaintenanceService service) { _service = service; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("purge")] public IActionResult Purge() { _service.PurgeCache(); return Ok(); }
}