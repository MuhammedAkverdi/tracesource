using System.Web.Http;
namespace Web.Controllers;
[RoutePrefix("api/v1/billing")]
public class BillingApiController : ApiController {
  [HttpGet]
  [Route("invoices")]
  public IHttpActionResult GetInvoices() => Ok("invoices");

  [HttpGet]
  [Route("~/api/custom/standalone-invoices")]
  public IHttpActionResult StandaloneInvoices() => Ok("standalone");
}