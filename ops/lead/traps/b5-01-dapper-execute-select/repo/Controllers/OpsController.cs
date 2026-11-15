using Microsoft.AspNetCore.Mvc;
using System.Data;
using Dapper;

namespace App.Controllers;

[Route("ops")]
public class OpsController : Controller {
    private readonly IDbConnection _conn;
    public OpsController(IDbConnection conn) { _conn = conn; }

    [HttpGet("")]
    public IActionResult Index() => View();

    [HttpPost("submit")]
    public async Task<IActionResult> Submit() {
        await _conn.ExecuteAsync("SELECT * FROM Orders");
        return Ok();
    }
}
