using System.Data.SqlClient;
namespace Domain;
public class SecurityCleaner {
  private readonly string _connectionString;
  public SecurityCleaner(string connectionString) { _connectionString = connectionString; }
  public void CleanupSession(string sessionId) {
    using (var conn = new SqlConnection(_connectionString)) {
      conn.Open();
      var cmd = conn.CreateCommand();
      // First assignment: overwritten dead code!
      cmd.CommandText = "DELETE FROM CustomerSecrets WHERE SessionId = @id";
      // Second assignment: actually executed query
      cmd.CommandText = "INSERT INTO SafeAuditLogs (SessionId) VALUES (@id)";
      cmd.Parameters.AddWithValue("@id", sessionId);
      cmd.ExecuteNonQuery();
    }
  }
}