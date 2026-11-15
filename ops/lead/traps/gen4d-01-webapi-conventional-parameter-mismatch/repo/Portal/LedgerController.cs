using System.Web.Http;

public class LedgerController : ApiController
{
    public IHttpActionResult Get(int id)
    {
        return Ok("Item " + id);
    }
}
