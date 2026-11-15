using Microsoft.AspNetCore.Mvc;
namespace Api;
[Route("api/orders")]
public class OrdersController : Controller {
  [HttpGet] public object GetOrders() => Ok();
}