using Domain;
using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
[Route("checkout")]
public class CheckoutController : Controller {
  private readonly IFeatureChecker _features = new ConfigFeatureChecker();
  private readonly FastCheckoutService _fast = new FastCheckoutService();
  private readonly LegacyCheckoutService _legacy = new LegacyCheckoutService();
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("complete")] public IActionResult Complete() {
    if (_features.IsFeatureEnabled("EnableFastCheckout")) {
      _fast.Execute();
    } else {
      _legacy.Execute();
    }
    return Ok();
  }
}