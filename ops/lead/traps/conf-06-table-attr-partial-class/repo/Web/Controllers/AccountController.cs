using Data;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("accounts")]
public class AccountController : Controller {
  private readonly AccountContext _db = new AccountContext();
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("create")] public IActionResult Create() {
    _db.Accounts.Add(new AccountEntry { Title = "Checking" });
    _db.SaveChanges();
    return Ok();
  }
}