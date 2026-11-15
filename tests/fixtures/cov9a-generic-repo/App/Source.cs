using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Cov9aApp;

public class Kart
{
    public int Id { get; set; }
}

public class XDbContext : DbContext
{
    public DbSet<Kart> Kartlar { get; set; } = null!;

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<Kart>().ToTable("tbl_kart");
    }
}

public interface IRepository<T> where T : class { Task<T?> GetByIdAsync(int id); }
public class Repository<T> : IRepository<T> where T : class {
    private readonly XDbContext _context;
    public Repository(XDbContext context) { _context = context; }
    public async Task<T?> GetByIdAsync(int id) { return await _context.Set<T>().FindAsync(id); }
}

public class KartController : Controller
{
    private readonly IRepository<Kart> _repo;
    public KartController(IRepository<Kart> repo)
    {
        _repo = repo;
    }

    [HttpGet("/kart")]
    public IActionResult Index() => View();

    [HttpGet("/kart/{id}")]
    public async Task<IActionResult> Detay(int id)
    {
        var kart = await _repo.GetByIdAsync(id);
        return Ok(kart);
    }
}
