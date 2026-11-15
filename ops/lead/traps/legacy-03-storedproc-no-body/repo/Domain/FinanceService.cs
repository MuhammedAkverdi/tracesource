using System.Data;
using System.Data.SqlClient;
namespace Domain;
public class FinanceService {
  private readonly string _connStr;
  public FinanceService(string connStr) { _connStr = connStr; }
  public void RunMonthlyRecalculation() {
    using (var conn = new SqlConnection(_connStr)) {
      conn.Open();
      using (var cmd = new SqlCommand("sp_RecalculateMonthlyInterest", conn)) {
        cmd.CommandType = CommandType.StoredProcedure;
        cmd.Parameters.AddWithValue("@Year", 2026);
        cmd.ExecuteNonQuery();
      }
    }
  }
}