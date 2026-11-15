using Microsoft.AspNetCore.Mvc;

public class DockController : Controller
{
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
