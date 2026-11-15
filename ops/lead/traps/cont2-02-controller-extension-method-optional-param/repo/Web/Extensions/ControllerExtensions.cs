using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;

namespace Web.Extensions {
    public static class ControllerExtensions {
        public static IActionResult RedirectWithAudit(this Controller c, string actionName, string reason = "UserAction") {
            using (var conn = new SqlConnection("Server=localhost;Database=BankDb;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_ext_audit (Action, Reason) VALUES (@a, @r)", conn)) {
                    cmd.Parameters.AddWithValue("@a", actionName);
                    cmd.Parameters.AddWithValue("@r", reason);
                    cmd.ExecuteNonQuery();
                }
            }
            return new RedirectToActionResult(actionName, null, null);
        }
    }
}
