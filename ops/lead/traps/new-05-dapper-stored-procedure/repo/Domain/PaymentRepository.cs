using System.Data;
namespace Domain;
public class PaymentRepository {
  private readonly IDbConnection _conn;
  public PaymentRepository(IDbConnection conn) { _conn = conn; }
  public void Process(int id, decimal amt) {
    _conn.Execute("sp_ProcessPaymentTransaction", new { id, amt }, commandType: CommandType.StoredProcedure);
  }
}
public static class DapperShim {
  public static int Execute(this IDbConnection c, string sql, object p = null, CommandType? commandType = null) => 0;
}