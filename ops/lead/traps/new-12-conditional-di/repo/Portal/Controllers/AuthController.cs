using Microsoft.AspNetCore.Mvc;
namespace Portal.Controllers;
[Route("auth")]
public class AuthController : Controller {
  private readonly IAuthService _auth;
  public AuthController(IAuthService auth) { _auth = auth; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("login")] public IActionResult Login() { _auth.Authorize(); return Ok(); }
}