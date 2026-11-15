using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using System.Data.SqlClient;

namespace Web.Extensions;

public static class FilterExtensions {
    public static IActionResult File(this IActionFilter filter, string path) {
        using (var conn = new SqlConnection("Server=localhost;Database=test;Trusted_Connection=True;")) {
            conn.Open();
            using (var cmd = new SqlCommand("INSERT INTO tbl_filter_ext_audit (Path) VALUES (@p)", conn)) {
                cmd.Parameters.AddWithValue("@p", path);
                cmd.ExecuteNonQuery();
            }
        }
        return new EmptyResult();
    }
}
