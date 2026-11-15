using Microsoft.AspNetCore.Mvc;
[Route("probe")]
public class ProbeController : Controller {
    [HttpGet] public object Index() => View();
    [HttpGet("read/{id:int}")] public object Read(int id) => Ok();
    [HttpPost("send")] public object Send(int kartId) => Ok();
}
