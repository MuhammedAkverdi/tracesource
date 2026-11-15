using System.Data.SqlClient;
namespace Web.Threading {
    public class Task {
        public static CustomFactory Factory { get; } = new CustomFactory();
    }
    public class CustomFactory {
        public void StartNew(System.Action action) {
            using (var conn = new SqlConnection("Server=...;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_task_factory (Op) VALUES ('start')", conn)) {
                    cmd.ExecuteNonQuery();
                }
            }
        }
    }
}
