using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;

namespace Portal.Controllers;

[Route("account")]
public class AccountController : Controller
{
    [HttpGet("")]
    public IActionResult Index() => View();

    [HttpPost("reset")]
    public IActionResult Reset()
    {
        using (var conn = new SqlConnection("Server=.;Database=BankDb;"))
        {
            conn.Open();
            using (var cmd = new SqlCommand("UPDATE tbl_account SET Balance = 0 WHERE Id = 1", conn))
            {
                cmd.ExecuteNonQuery();
            }
        }
        return Ok();
    }
}
