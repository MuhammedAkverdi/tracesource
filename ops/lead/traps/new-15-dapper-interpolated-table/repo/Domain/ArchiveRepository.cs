using System;
using System.Data;
namespace Domain;
public class ArchiveRepository {
  private readonly IDbConnection _conn;
  public ArchiveRepository(IDbConnection conn) { _conn = conn; }
  public void ArchiveOldRecords() {
    string partition = DateTime.UtcNow.ToString("yyyyMM");
    string sql = $"INSERT INTO Transactions_{partition} SELECT * FROM TempTransactions";
    _conn.Execute(sql);
  }
}
public static class DapperShim {
  public static int Execute(this IDbConnection conn, string sql) => 0;
}