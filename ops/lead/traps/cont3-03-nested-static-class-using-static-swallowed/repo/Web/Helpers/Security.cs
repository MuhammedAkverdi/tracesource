using System.Data.SqlClient;

namespace Web.Helpers {
    public static class Security {
        public static class Audit {
            public static void File(string path) {
                using (var conn = new SqlConnection("Server=localhost;Database=BankDb;")) {
                    conn.Open();
                    using (var cmd = new SqlCommand("INSERT INTO tbl_nested_audit (Path) VALUES (@p)", conn)) {
                        cmd.Parameters.AddWithValue("@p", path);
                        cmd.ExecuteNonQuery();
                    }
                }
            }
        }
    }
}
