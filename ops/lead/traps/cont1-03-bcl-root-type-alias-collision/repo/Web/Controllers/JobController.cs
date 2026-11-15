using Microsoft.AspNetCore.Mvc;
using Task = Web.Services.BackgroundJobRunner;

namespace Web.Controllers;

[Route("Job")]
public class JobController : Controller
{
    [HttpGet("")]
    public IActionResult Index() => View();

    [HttpPost("Run")]
    public IActionResult Run()
    {
        Task.ExecuteJob();
        return Ok();
    }
}
