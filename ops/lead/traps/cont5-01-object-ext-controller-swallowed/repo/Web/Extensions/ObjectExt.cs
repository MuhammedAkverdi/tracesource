using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;

namespace Web.Extensions;

public static class ObjectExt
{
    public static IActionResult File(this object obj, string path)
    {
        using (var conn = new SqlConnection("Server=localhost;Database=test;Trusted_Connection=True;"))
        {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_object_ext_audit (Path) VALUES (@p)", conn))
            {
                cmd.Parameters.AddWithValue("@p", path);
                cmd.ExecuteNonQuery();
            }
        }
        return new EmptyResult();
    }
}
