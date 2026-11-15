using System.Data;
namespace Domain;
public class ReportRepository {
  private readonly IDbConnection _conn;
  public ReportRepository(IDbConnection conn) { _conn = conn; }
  public void RunReport(string tableName) {
    string sql = "UPDATE " + tableName + " SET Processed = 1";
    _conn.Execute(sql);
  }
}
public static class DapperShim {
  public static int Execute(this IDbConnection conn, string sql, object param = null) => 0;
}