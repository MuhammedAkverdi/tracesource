using Bank.Web.Services;
using Microsoft.AspNetCore.Mvc;

namespace Bank.Web.Controllers;

[Route("transactions")]
public class TransactionsController : Controller
{
    private readonly IBankApiClient _apiClient;

    public TransactionsController(IBankApiClient apiClient)
    {
        _apiClient = apiClient;
    }

    [HttpGet("")]
    public async Task<IActionResult> Index([FromQuery] string? q, [FromQuery] string? type)
    {
        var transactions = await _apiClient.GetTransactionsAsync(q, type);
        ViewBag.SearchQuery = q;
        ViewBag.SelectedType = type;
        return View(transactions);
    }

    [HttpGet("{id:int}")]
    public async Task<IActionResult> Detail(int id)
    {
        var transaction = await _apiClient.GetTransactionByIdAsync(id);
        if (transaction == null) return NotFound();
        return View(transaction);
    }
}
