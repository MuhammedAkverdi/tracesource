using Microsoft.AspNetCore.Mvc;using Microsoft.Extensions.DependencyInjection;
namespace App;
public interface IStore { object Execute(); }
public class FirstStore : IStore { public object Execute() => null; }
public class SecondStore : IStore { public object Execute() => null; }
[Route("probe")]
public class ProbeController : Controller {
  private readonly IStore _store;
  public ProbeController([FromKeyedServices("k")] IStore store) { _store = store; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("run")] public object Run() => _store.Execute();
}