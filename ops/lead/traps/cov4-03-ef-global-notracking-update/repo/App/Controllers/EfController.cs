using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
namespace App.Controllers;
[Table("Entries", Schema = "ledger")]
public class Entry {
  public int Id { get; set; }
  public decimal Amount { get; set; }
}
public class AppDb : DbContext {
  public AppDb(DbContextOptions<AppDb> o) : base(o) {}
  protected override void OnConfiguring(DbContextOptionsBuilder b) {
    b.UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking);
  }
  public DbSet<Entry> Entries { get; set; }
}
public class EfController : Controller {
  private readonly AppDb _db;
  public EfController(AppDb db) { _db = db; }
  [HttpPost] public async Task<IActionResult> UpdateEntry(int id) {
    var e = await _db.Entries.FirstOrDefaultAsync(x => x.Id == id);
    if (e == null) return NotFound();
    e.Amount = 5;
    await _db.SaveChangesAsync();
    return Ok();
  }
}