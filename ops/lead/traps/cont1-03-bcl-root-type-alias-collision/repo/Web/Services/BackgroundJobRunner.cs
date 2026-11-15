using System.Data.SqlClient;

namespace Web.Services;

public class BackgroundJobRunner
{
    public static void ExecuteJob()
    {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("UPDATE tbl_background_jobs SET Status = 1", conn);
        cmd.ExecuteNonQuery();
    }
}
