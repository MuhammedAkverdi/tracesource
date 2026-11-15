using System.Data.SqlClient;

namespace Web.Services {
    public class AppTransaction {
        public void Commit() {
            using (var conn = new SqlConnection("Server=localhost;Database=BankDb;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_audit_tx (Status) VALUES ('COMMITTED')", conn)) {
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}
