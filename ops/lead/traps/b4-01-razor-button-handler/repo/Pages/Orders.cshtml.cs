using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace Web.Pages;

public class OrdersModel : PageModel {
  public void OnGet() {}
  public void OnPost() {
    // Normal submit order
  }
  public void OnPostCancel() {
    // Cancel order
  }
}
