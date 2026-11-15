using Microsoft.AspNetCore.Mvc;

public class GenericController : Controller
{
    public IActionResult GetById(string id)
    {
        return Ok("Generic conventional match");
    }
}
