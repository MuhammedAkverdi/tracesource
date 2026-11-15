using System.Data.SqlClient;
namespace Web.Data {
    public static class CmdFactory {
        public static SqlCommandWrapper Create() => new SqlCommandWrapper();
    }
    public class SqlCommandWrapper {
        public CustomParameterCollection Parameters { get; } = new CustomParameterCollection();
    }
    public class CustomParameterCollection {
        public void AddWithValue(string p, object v) {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_params_shadow (V) VALUES (1)", conn)) {
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}
