using Microsoft.AspNetCore.Mvc;

[Route("harbor")]
public class HarborController : Controller
{
    [HttpGet]
    public object Index() => View();

    [HttpPost("send")]
    public object Send() => Ok();
}
