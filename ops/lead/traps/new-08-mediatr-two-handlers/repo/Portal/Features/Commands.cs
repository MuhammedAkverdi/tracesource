using System.Threading;
using System.Threading.Tasks;
using MediatR;
namespace Portal.Features;
public class CreateUserCommand : IRequest<bool> { public string Name { get; set; } }
public class HandlerA : IRequestHandler<CreateUserCommand, bool> {
  public Task<bool> Handle(CreateUserCommand request, CancellationToken cancellationToken) => Task.FromResult(true);
}
public class HandlerB : IRequestHandler<CreateUserCommand, bool> {
  public Task<bool> Handle(CreateUserCommand request, CancellationToken cancellationToken) => Task.FromResult(false);
}