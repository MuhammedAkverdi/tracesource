using Services;
using System;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("plugins")]
public class PluginController : Controller {
  private readonly IServiceProvider _services;
  public PluginController(IServiceProvider services) { _services = services; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("run")] public IActionResult Run() {
    string typeName = "Services.DbPluginWorker, Services";
    Type resolvedType = Type.GetType(typeName);
    var worker = (IPluginWorker)_services.GetService(resolvedType);
    worker.DoWork();
    return Ok();
  }
}