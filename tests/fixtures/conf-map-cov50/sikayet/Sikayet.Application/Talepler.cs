namespace Sikayet.Application;

public sealed class Talep
{
    public int Id { get; set; }
    public required string Reference { get; set; }
    public string Status { get; set; } = "Active";
}
public readonly record struct TalepId(int Value);
public sealed record TalepDto(int Id, string Reference, string Status);
public sealed record ActiveTaleplerSpec(int? Id);
public interface ITalepRepository
{
    Task<IReadOnlyList<TalepDto>> ListAsync(ActiveTaleplerSpec spec, CancellationToken ct);
    Task<int> SaveAsync(int id, string state, CancellationToken ct);
    Task<IEnumerable<string>> AttachmentsAsync(int id);
}
public sealed record ReadTalepler(int? Id) : IRequest<IReadOnlyList<TalepDto>>;
public sealed record ChangeTalep(int Id, string State) : IRequest<int>;
public sealed record EscalateTalep(int Id) : IRequest<int>;
public sealed class ReadTaleplerHandler(ITalepRepository repo) : IRequestHandler<ReadTalepler, IReadOnlyList<TalepDto>>
{
    public Task<IReadOnlyList<TalepDto>> Handle(ReadTalepler request, CancellationToken ct)
        => repo.ListAsync(new ActiveTaleplerSpec(request.Id), ct);
}
public sealed class ChangeTalepHandler(ITalepRepository repo) : IRequestHandler<ChangeTalep, int>
{
    public Task<int> Handle(ChangeTalep request, CancellationToken ct)
        => repo.SaveAsync(request.Id, request.State, ct);
}
public sealed class FirstEscalationHandler(ITalepRepository repo) : IRequestHandler<EscalateTalep, int>
{
    public Task<int> Handle(EscalateTalep request, CancellationToken ct)
        => repo.SaveAsync(request.Id, "FirstInceleme", ct);
}
public sealed class SecondEscalationHandler(ITalepRepository repo) : IRequestHandler<EscalateTalep, int>
{
    public Task<int> Handle(EscalateTalep request, CancellationToken ct)
        => repo.SaveAsync(request.Id, "SecondInceleme", ct);
}
public sealed class ValidationBehavior<TRequest, TResponse> : IPipelineBehavior<TRequest, TResponse> where TRequest : notnull
{
    public Task<TResponse> Handle(TRequest request, RequestHandlerDelegate<TResponse> next, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(request);
        return next();
    }
}
