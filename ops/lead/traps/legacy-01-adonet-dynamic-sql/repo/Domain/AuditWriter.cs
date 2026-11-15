using System;
using System.Data;
using System.Data.SqlClient;
namespace Domain;
public class AuditWriter {
  private readonly string _connectionString;
  public AuditWriter(string connectionString) { _connectionString = connectionString; }
  public void LogActivity(string dynamicTargetTable, string message) {
    using (var conn = new SqlConnection(_connectionString)) {
      conn.Open();
      string sql = "INSERT INTO " + dynamicTargetTable + " (LogMsg, LogDate) VALUES (@msg, @dt)";
      using (var cmd = new SqlCommand(sql, conn)) {
        cmd.Parameters.AddWithValue("@msg", message);
        cmd.Parameters.AddWithValue("@dt", DateTime.UtcNow);
        cmd.ExecuteNonQuery();
      }
    }
  }
}