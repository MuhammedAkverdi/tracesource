using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;

namespace Web.Extensions;

public static class CustomExtensions {
    public static IActionResult File<TController>(this TController controller, string path) where TController : Controller {
        using (var conn = new SqlConnection("Server=localhost;Database=test;Trusted_Connection=True;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_generic_ext_audit (Path) VALUES (@p)", conn)) {
                cmd.Parameters.AddWithValue("@p", path);
                cmd.ExecuteNonQuery();
            }
        }
        return new EmptyResult();
    }
}
