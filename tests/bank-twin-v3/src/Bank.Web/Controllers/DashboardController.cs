using Bank.Core.Controllers;
using Bank.Web.Models;
using Bank.Web.Services;
using Microsoft.AspNetCore.Mvc;

namespace Bank.Web.Controllers;

[Route("")]
[Route("dashboard")]
public class DashboardController : BaseController
{
    private readonly IBankApi _apiClient;

    public DashboardController(IBankApi apiClient)
    {
        _apiClient = apiClient;
    }

    [HttpGet("")]
    public async Task<IActionResult> Index()
    {
        var accounts = await _apiClient.GetAccountsAsync();
        var cards = await _apiClient.GetCardsAsync();
        var transactions = await _apiClient.GetTransactionsAsync();

        var vm = new DashboardViewModel
        {
            Accounts = accounts,
            Cards = cards,
            RecentTransactions = transactions.Take(5).ToList()
        };

        return View(vm);
    }
}
