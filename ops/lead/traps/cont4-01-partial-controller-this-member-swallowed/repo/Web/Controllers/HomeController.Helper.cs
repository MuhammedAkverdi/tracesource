using Microsoft.AspNetCore.Mvc;

namespace Web.Controllers {
    public partial class HomeController {
        public void File(string path) {
            AuditService.Record(path);
        }
    }

    public static class AuditService {
        public static void Record(string p) {
        }
    }
}
