using Microsoft.AspNetCore.Mvc;

public class GenericController : Controller
{
    [HttpGet("calc/{id}")]
    public IActionResult GetById(string id)
    {
        return Ok("Generic attribute match");
    }
}
