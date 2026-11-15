using Microsoft.AspNetCore.Mvc;

[Route("harbor")]
public class HomeController : Controller {
    [HttpGet]
    public object Index() => View();

    [HttpPost("initial")]
    public object Initial() => Ok();

    [HttpPost("mutated")]
    public object Mutated() => Ok();
}
