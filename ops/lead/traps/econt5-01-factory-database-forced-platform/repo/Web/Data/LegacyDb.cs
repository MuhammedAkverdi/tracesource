using System.Data.SqlClient;
namespace Web.Data {
    public static class DbFactory {
        public static LegacyDb Create() => new LegacyDb();
    }
    public class LegacyDb {
        public LegacyDatabase Database { get; } = new LegacyDatabase();
    }
    public class LegacyDatabase {
        public void CommitTransaction() {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_legacy_tx (Op) VALUES ('commit')", conn)) {
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}
