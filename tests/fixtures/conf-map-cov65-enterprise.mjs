import { compositionFixture } from './conf-map-cov65.mjs';

// Exact persistence source from the leader's second reproduction, including
// the non-generic abstract context constructor and configuration-provider input.
export const enterprisePersistence =`using AutoMapper;
using AutoMapper.QueryableExtensions;
using Dapper;
using Fon.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using System.Data;
namespace Fon.Persistence;
public sealed class FonPosition
{
    public int Id { get; set; }
    public string Code { get; set; } = "";
    public bool Frozen { get; set; }
    public decimal Units { get; set; }
}
public abstract class VarlikContextBase : DbContext
{
    protected VarlikContextBase(DbContextOptions options) : base(options) { }
    protected override void OnModelCreating(ModelBuilder builder)
        => builder.ApplyConfigurationsFromAssembly(typeof(FonContext).Assembly);
}
public sealed class FonContext : VarlikContextBase
{
    public FonContext(DbContextOptions<FonContext> options) : base(options) { }
    public DbSet<FonPosition> Positions => Set<FonPosition>();
}
public sealed class FonConfiguration : IEntityTypeConfiguration<FonPosition>
{
    public void Configure(EntityTypeBuilder<FonPosition> builder)
    {
        builder.ToTable("varlik_fund_positions");
        builder.HasKey(x => x.Id);
    }
}
public sealed class FonProfile : Profile
{
    public FonProfile() => CreateMap<FonPosition, FonDto>();
}
public sealed class FonRepository
{
    private readonly FonContext _db;
    private readonly IConfigurationProvider _mapping;
    public FonRepository(FonContext db, IConfigurationProvider mapping) { _db = db; _mapping = mapping; }
    public Task<List<FonDto>> Overview()
        => _db.Positions.ProjectTo<FonDto>(_mapping).ToListAsync();
    public Task<FonPosition?> Holding(int id)
        => _db.Positions.SingleOrDefaultAsync(x => x.Id == id);
    public Task<IEnumerable<string>> Export()
        => _db.Database.GetDbConnection().QueryAsync<string>(
            "usp_varlik_position_export", commandType: CommandType.StoredProcedure);
    public Task<int> Freeze(int id)
        => _db.Positions.Where(x => x.Id == id).ExecuteUpdateAsync(s => s.SetProperty(x => x.Frozen, true));
    public async Task<int> Change(int id, decimal units)
    {
        var position = await _db.Positions.SingleAsync(x => x.Id == id);
        position.Units += units;
        return await _db.SaveChangesAsync();
    }
}
public sealed class FonService
{
    private readonly FonRepository _repo;
    public FonService(FonRepository repo) { _repo = repo; }
    public Task<List<FonDto>> Overview() => _repo.Overview();
    public Task<FonPosition?> Holding(int id) => _repo.Holding(id);
    public Task<IEnumerable<string>> Export() => _repo.Export();
    public Task<int> Freeze(int id) => _repo.Freeze(id);
    public Task<int> Rebalance(int id) => _repo.Change(id, 2);
    public Task<int> Redeem(int id) => _repo.Change(id, -1);
    public Task<int> Subscribe(int id) => _repo.Change(id, 1);
}`;

export function enterpriseFixture(options) {
  const s = compositionFixture(options);
  s.set('app2/Kalici/Types.cs', enterprisePersistence);
  s.set('app2/Sozlesme/FonDto.cs', 'namespace Fon.Contracts; public class FonDto { public int Id { get; set; } }');
  s.set('app2/Api/Program.cs', s.get('app2/Api/Program.cs').replace('Kurum.Kalici', 'Fon.Persistence').replace('FonProfili', 'FonProfile'));
  s.set('app2/Api/FonController.cs', s.get('app2/Api/FonController.cs').replace('Kurum.Kalici', 'Fon.Persistence').replace('public int Ozet() => _service.Ozet()', 'public Task<System.Collections.Generic.List<Fon.Contracts.FonDto>> Ozet() => _service.Overview()'));
  return s;
}
