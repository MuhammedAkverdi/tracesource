using Microsoft.AspNetCore.Mvc;
namespace Portal;
public class BrokenService {
  public object Run() => null;
}
[Route("test")]
public class TestController : Controller {
  private readonly BrokenService svc;
  public TestController(BrokenService s) { svc = s; }
  [HttpGet("")] public object Index() => View();
  [HttpGet("run")] public object Run() => svc.Run();
}
public class Other : Missing.Namespace.UnresolvedClass {}