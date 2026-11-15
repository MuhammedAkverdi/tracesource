using Microsoft.AspNetCore.Mvc;
using System.Data;
using Dapper;

namespace App.Controllers;

public class UserItem {
    public int Id { get; set; }
    public string Name { get; set; }
}

[Route("users")]
public class UsersController : Controller {
    private readonly IDbConnection _conn;
    public UsersController(IDbConnection conn) { _conn = conn; }

    [HttpGet("")]
    public IActionResult Index() => View();

    [HttpGet("list")]
    public async Task<IActionResult> List() {
        var items = await _conn.QueryAsync<UserItem>("SELECT Id, Name FROM Users");
        return Ok(items);
    }
}
