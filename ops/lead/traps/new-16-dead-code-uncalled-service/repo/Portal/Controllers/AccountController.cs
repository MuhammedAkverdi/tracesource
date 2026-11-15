using Microsoft.AspNetCore.Mvc;
using Portal.Services;
namespace Portal.Controllers;
[Route("account")]
public class AccountController : Controller {
  private readonly AccountService _svc;
  public AccountController(AccountService svc) { _svc = svc; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("profile")] public IActionResult Profile() {
    _svc.GetProfile();
    return Ok();
  }
}