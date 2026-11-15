using Microsoft.EntityFrameworkCore;
namespace Sube.Domain;
public interface IRepository<T> where T : class
{
    Task AddAsync(T entity, CancellationToken ct);
    Task<T?> FindAsync(int id, CancellationToken ct);
}
public class Repository<T> : IRepository<T> where T : class
{
    private readonly GiseDbContext _db;
    public Repository(GiseDbContext db) { _db = db; }
    public async Task AddAsync(T entity, CancellationToken ct)
    {
        await _db.Set<T>().AddAsync(entity, ct);
    }
    public async Task<T?> FindAsync(int id, CancellationToken ct)
    {
        return await _db.Set<T>().FindAsync(new object[] { id }, ct);
    }
}
public interface IUnitOfWork { Task<int> SaveAsync(CancellationToken ct); }
public class UnitOfWork : IUnitOfWork
{
    private readonly GiseDbContext _db;
    public UnitOfWork(GiseDbContext db) { _db = db; }
    public async Task<int> SaveAsync(CancellationToken ct)
    {
        return await _db.SaveChangesAsync(ct);
    }
}
public class GiseRepository
{
    private readonly GiseDbContext _db;
    public GiseRepository(GiseDbContext db) { _db = db; }
    public async Task<List<KumbaraOrder>> ListAsync(CancellationToken ct)
    {
        return await _db.Records.Include(x => x.Entries).ThenInclude(x => x.Code)
            .Where(x => x.Status != "Archived").OrderBy(x => x.Id).ToListAsync(ct);
    }
    public async Task<KumbaraOrder?> DetailAsync(int id, CancellationToken ct)
    {
        return await _db.Records.FirstOrDefaultAsync(x => x.Id == id, ct);
    }
    public async Task ChangeAsync(int id, string status, CancellationToken ct)
    {
        var record = await _db.Records.SingleAsync(x => x.Id == id, ct);
        record.Status = status;
        await _db.SaveChangesAsync(ct);
    }
}
