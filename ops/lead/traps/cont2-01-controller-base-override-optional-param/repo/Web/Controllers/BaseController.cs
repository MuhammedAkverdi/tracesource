using Microsoft.AspNetCore.Mvc;
using System.Data.SqlClient;

namespace Web.Controllers {
    public abstract class BaseController : Controller {
        public IActionResult RedirectToAction(string actionName, object routeValues = null) {
            using (var conn = new SqlConnection("Server=localhost;Database=BankDb;")) {
                conn.Open();
                using (var cmd = new SqlCommand("INSERT INTO tbl_redirect_audit (Action) VALUES (@a)", conn)) {
                    cmd.Parameters.AddWithValue("@a", actionName);
                    cmd.ExecuteNonQuery();
                }
            }
            return base.RedirectToAction(actionName, routeValues);
        }
    }
}
