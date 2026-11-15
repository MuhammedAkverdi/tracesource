using Microsoft.AspNetCore.Mvc;

[Route("Dock")]
public class DockController : Controller
{
    [HttpGet("Index")]
    public object Index()
    {
        var model = new Model();
        return View(model);
    }
}

public class Model
{
    public string Id { get; set; }
}
