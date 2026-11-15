using Microsoft.EntityFrameworkCore;
namespace Sube.Domain;
public abstract class KurumsalDbContext : DbContext
{
    protected KurumsalDbContext(DbContextOptions options) : base(options) { }
}
public class GiseDbContext : KurumsalDbContext
{
    public GiseDbContext(DbContextOptions<GiseDbContext> options) : base(options) { }
    public DbSet<KumbaraOrder> Records => Set<KumbaraOrder>();
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(GiseDbContext).Assembly);
        modelBuilder.ApplyConfiguration(new GiseCodeConfiguration());
    }
}
