using Microsoft.AspNetCore.Mvc;

namespace App.Controllers;

public class OrderController : Controller
{
    public IActionResult Index() => View();
}
