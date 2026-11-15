using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers;

[Route("Transfer")]
public class TransferController : Controller
{
    [HttpGet("")]
    public IActionResult Index() => View();

    [HttpPost("Execute")]
    public IActionResult Execute(int targetId, decimal amount)
    {
        // Calling unmodeled business method on this (omitted base class or extension method)
        this.ProcessAccountTransfer(targetId, amount);
        return Ok();
    }
}
