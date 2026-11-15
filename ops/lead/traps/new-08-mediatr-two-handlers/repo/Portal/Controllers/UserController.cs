using Microsoft.AspNetCore.Mvc;
using MediatR;
using Portal.Features;
using System.Threading.Tasks;
namespace Portal.Controllers;
[Route("user")]
public class UserController : Controller {
  private readonly IMediator _mediator;
  public UserController(IMediator mediator) { _mediator = mediator; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("create")] public async Task<IActionResult> Create() {
    await _mediator.Send(new CreateUserCommand { Name = "test" });
    return Ok();
  }
}