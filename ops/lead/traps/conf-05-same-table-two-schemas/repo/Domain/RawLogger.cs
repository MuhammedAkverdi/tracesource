using System;
using System.Data;
using System.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
namespace Domain;
public class SecurityEvent { public int Id { get; set; } }
public class BillingEvent { public int Id { get; set; } }
public class AppDbContext : DbContext {
  public DbSet<SecurityEvent> SecEvents { get; set; }
  public DbSet<BillingEvent> BillEvents { get; set; }
  protected override void OnModelCreating(ModelBuilder modelBuilder) {
    modelBuilder.Entity<SecurityEvent>().ToTable("SystemEvents", "security");
    modelBuilder.Entity<BillingEvent>().ToTable("SystemEvents", "billing");
  }
}
public class RawEventLogger {
  private readonly string _cs;
  public RawEventLogger(string cs) { _cs = cs; }
  public void LogEvent(string msg) {
    using var conn = new SqlConnection(_cs);
    conn.Open();
    using var cmd = new SqlCommand("INSERT INTO SystemEvents (EventTime, Message) VALUES (@t, @m)", conn);
    cmd.Parameters.AddWithValue("@t", DateTime.UtcNow);
    cmd.Parameters.AddWithValue("@m", msg);
    cmd.ExecuteNonQuery();
  }
}