using Microsoft.AspNetCore.Mvc;

[Route("harbor")]
public class HomeController : Controller {
    [HttpGet]
    public object Index() => View();

    [HttpPost("send")]
    public object Send() => Ok();
}
