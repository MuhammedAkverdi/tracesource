using System.Data.SqlClient;

namespace Web.Extensions;

public static class StringExtensions
{
    public static void SaveAuditRecord(this string eventName)
    {
        using var conn = new SqlConnection("Server=...;");
        conn.Open();
        using var cmd = new SqlCommand("INSERT INTO tbl_audit_events (Name) VALUES (@n)", conn);
        cmd.Parameters.AddWithValue("@n", eventName);
        cmd.ExecuteNonQuery();
    }
}
