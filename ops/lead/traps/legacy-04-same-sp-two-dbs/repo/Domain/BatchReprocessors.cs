using System.Data;
using System.Data.SqlClient;
namespace Domain;
public class CoreDbManager {
  private readonly string _coreConn;
  public CoreDbManager(string coreConn) { _coreConn = coreConn; }
  public void ExecuteArchive() {
    using (var conn = new SqlConnection(_coreConn)) {
      conn.Open();
      using (var cmd = new SqlCommand("sp_ArchiveData", conn)) {
        cmd.CommandType = CommandType.StoredProcedure;
        cmd.ExecuteNonQuery();
      }
    }
  }
}
public class ReportingDbManager {
  private readonly string _reportConn;
  public ReportingDbManager(string reportConn) { _reportConn = reportConn; }
  public void ExecuteArchive() {
    using (var conn = new SqlConnection(_reportConn)) {
      conn.Open();
      using (var cmd = new SqlCommand("sp_ArchiveData", conn)) {
        cmd.CommandType = CommandType.StoredProcedure;
        cmd.ExecuteNonQuery();
      }
    }
  }
}