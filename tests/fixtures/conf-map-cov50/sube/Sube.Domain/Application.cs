using AutoMapper;
using AutoMapper.QueryableExtensions;
using FluentValidation;
using MediatR;
using Microsoft.EntityFrameworkCore;
namespace Sube.Domain;
public record BrowseQuery : IRequest<List<GiseDto>>;
public class BrowseQueryHandler : IRequestHandler<BrowseQuery, List<GiseDto>>
{
    private readonly GiseRepository _repo;
    private readonly IMapper _mapper;
    public BrowseQueryHandler(GiseRepository repo, IMapper mapper) { _repo = repo; _mapper = mapper; }
    public async Task<List<GiseDto>> Handle(BrowseQuery request, CancellationToken ct)
    {
        return _mapper.Map<List<GiseDto>>(await _repo.ListAsync(ct));
    }
}
public record CreateCommand(SaveRequest Input) : IRequest<int>;
public class CreateCommandHandler : IRequestHandler<CreateCommand, int>
{
    private readonly IRepository<KumbaraOrder> _repo;
    private readonly IUnitOfWork _uow;
    private readonly IMapper _mapper;
    public CreateCommandHandler(IRepository<KumbaraOrder> repo, IUnitOfWork uow, IMapper mapper)
    { _repo = repo; _uow = uow; _mapper = mapper; }
    public async Task<int> Handle(CreateCommand request, CancellationToken ct)
    {
        var record = _mapper.Map<KumbaraOrder>(request.Input);
        await _repo.AddAsync(record, ct);
        await _uow.SaveAsync(ct);
        return record.Id;
    }
}
public class SaveValidator : AbstractValidator<SaveRequest>
{
    public SaveValidator() { RuleFor(x => x.Reference).NotEmpty(); RuleFor(x => x.Amount).GreaterThan(0); }
}
public class GiseProfile : Profile
{
    public GiseProfile()
    {
        CreateMap<KumbaraOrder, GiseDto>();
        CreateMap<SaveRequest, KumbaraOrder>();
    }
}
public class GiseService
{
    private readonly GiseRepository _repo;
    private readonly GiseDbContext _db;
    private readonly IMapper _mapper;
    public GiseService(GiseRepository repo, GiseDbContext db, IMapper mapper) { _repo = repo; _db = db; _mapper = mapper; }
    public async Task<GiseDto?> DetailAsync(int id, CancellationToken ct)
    {
        var record = await _repo.DetailAsync(id, ct);
        return record == null ? null : _mapper.Map<GiseDto>(record);
    }
    public async Task<List<GiseDto>> HistoryAsync(CancellationToken ct)
    {
        return await _db.Records.Where(x => x.Status == "Closed").OrderBy(x => x.Id)
            .ProjectTo<GiseDto>(_mapper.ConfigurationProvider).ToListAsync(ct);
    }
    public async Task ChangeAsync(int id, string status, CancellationToken ct)
    {
        await _repo.ChangeAsync(id, status, ct);
    }
}
