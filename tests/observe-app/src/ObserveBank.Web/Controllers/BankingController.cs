using Microsoft.AspNetCore.Mvc;
using ObserveBank.Web.Services;

namespace ObserveBank.Web.Controllers;

public sealed record WebTransferInput(int FromAccountId, int ToAccountId, decimal Amount);

public sealed class BankingController : Controller
{
    private readonly IBankGatewayClient _gateway;
    private readonly HttpClient _directHttpClient;

    public BankingController(IBankGatewayClient gateway, HttpClient directHttpClient)
    {
        _gateway = gateway;
        _directHttpClient = directHttpClient;
    }

    [HttpGet("/Banking/Index")]
    public IActionResult Index()
    {
        return View("Index");
    }

    [HttpGet("/Banking/Balance")]
    public async Task<IActionResult> Balance(int accountId = 101)
    {
        var json = await _gateway.FetchBalanceJsonAsync(accountId);
        return Content(json, "application/json");
    }

    [HttpPost("/Banking/Transfer")]
    public async Task<IActionResult> Transfer([FromBody] WebTransferInput? input)
    {
        var fromId = input?.FromAccountId > 0 ? input.FromAccountId : 101;
        var toId = input?.ToAccountId > 0 ? input.ToAccountId : 102;
        var amount = input?.Amount > 0m ? input.Amount : 250.00m;
        var json = await _gateway.PostTransferJsonAsync(fromId, toId, amount);
        return Content(json, "application/json");
    }

    [HttpPost("/Banking/Statement")]
    public async Task<IActionResult> Statement([FromForm] int accountId = 101)
    {
        var resolvedId = accountId > 0 ? accountId : 101;
        var json = await _gateway.PostStatementJsonAsync(resolvedId);
        ViewData["LastResult"] = json;
        return View("Index");
    }

    [HttpPost("/Banking/AuditCheck")]
    public async Task<IActionResult> AuditCheck([FromQuery] string mode = "compliance", [FromQuery] int accountId = 101)
    {
        var json = await _gateway.PostAuditCheckJsonAsync(mode, accountId);
        return Content(json, "application/json");
    }

    [HttpGet("/Banking/StaticReport")]
    public async Task<IActionResult> StaticReport()
    {
        var json = await _directHttpClient.GetStringAsync("http://127.0.0.1:5192/api/bank/static-report");
        return Content(json, "application/json");
    }
}
