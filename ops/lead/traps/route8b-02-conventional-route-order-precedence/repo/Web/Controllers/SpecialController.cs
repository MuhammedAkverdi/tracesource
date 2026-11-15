using Microsoft.AspNetCore.Mvc;

public class SpecialController : Controller
{
    public IActionResult GetSpecial()
    {
        return Ok("Special conventional match");
    }
}
