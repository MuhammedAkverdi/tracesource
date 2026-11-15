using Dapper;
using Sikayet.Application;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
namespace Sikayet.Infrastructure;

public abstract class OperationsContext(DbContextOptions options) : DbContext(options)
{
    protected override void OnModelCreating(ModelBuilder modelBuilder)
        => modelBuilder.ApplyConfigurationsFromAssembly(typeof(TalepContext).Assembly);
}
public sealed class TalepContext(DbContextOptions<TalepContext> options) : OperationsContext(options)
{
    public DbSet<Talep> Talepler => Set<Talep>();
}
public sealed class TalepConfiguration : IEntityTypeConfiguration<Talep>
{
    public void Configure(EntityTypeBuilder<Talep> builder)
    {
        builder.ToTable("card_talep_register");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Reference).HasMaxLength(40);
    }
}
public sealed class TalepRepository(TalepContext db) : ITalepRepository
{
    public async Task<IReadOnlyList<TalepDto>> ListAsync(ActiveTaleplerSpec spec, CancellationToken ct)
        => await db.Talepler.Where(x => x.Status == "Active" && (spec.Id == null || x.Id == spec.Id))
            .Select(x => new TalepDto(x.Id, x.Reference, x.Status)).ToListAsync(ct);
    public async Task<int> SaveAsync(int id, string state, CancellationToken ct)
    {
        var entity = await db.Talepler.FindAsync(new object[] { id }, ct);
        if (entity is null) db.Talepler.Add(new Talep { Id = id, Reference = "SYNTHETIC", Status = state });
        else entity.Status = state;
        return await db.SaveChangesAsync(ct);
    }
    public Task<IEnumerable<string>> AttachmentsAsync(int id)
        => db.Database.GetDbConnection().QueryAsync<string>(
            "SELECT object_key FROM card_talep_documents WHERE talep_id = @id", new { id });
}
