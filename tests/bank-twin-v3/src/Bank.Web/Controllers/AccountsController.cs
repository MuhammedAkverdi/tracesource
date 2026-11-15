using Bank.Core.Controllers;
using Bank.Web.Models;
using Bank.Web.Services;
using Microsoft.AspNetCore.Mvc;

namespace Bank.Web.Controllers;

[Route("accounts")]
public class AccountsController : BaseController
{
    private readonly IBankApi _apiClient;

    public AccountsController(IBankApi apiClient)
    {
        _apiClient = apiClient;
    }

    [HttpGet("")]
    public async Task<IActionResult> Index([FromQuery] string? status, [FromQuery] string? currency)
    {
        var accounts = await _apiClient.GetAccountsAsync();
        if (!string.IsNullOrWhiteSpace(status))
        {
            accounts = accounts.Where(a => string.Equals(a.Status, status, StringComparison.OrdinalIgnoreCase)).ToList();
        }
        if (!string.IsNullOrWhiteSpace(currency))
        {
            accounts = accounts.Where(a => string.Equals(a.Currency, currency, StringComparison.OrdinalIgnoreCase)).ToList();
        }
        return View(accounts);
    }

    [HttpGet("{id:int}")]
    public async Task<IActionResult> Detail(int id)
    {
        var account = await _apiClient.GetAccountByIdAsync(id);
        if (account == null) return NotFound();

        var txs = await _apiClient.GetTransactionsByAccountIdAsync(id);
        var vm = new AccountDetailViewModel
        {
            Account = account,
            RecentTransactions = txs
        };
        return View(vm);
    }

    [HttpGet("{id:int}/settings")]
    public async Task<IActionResult> Settings(int id)
    {
        var account = await _apiClient.GetAccountByIdAsync(id);
        if (account == null) return NotFound();

        var form = new UpdateAccountSettingsForm
        {
            Status = account.Status
        };
        ViewBag.AccountId = id;
        ViewBag.AccountNumber = account.AccountNumber;
        return View(form);
    }

    [HttpPost("{id:int}/settings")]
    public async Task<IActionResult> Settings(int id, [FromForm] UpdateAccountSettingsForm form)
    {
        await _apiClient.UpdateAccountStatusAsync(id, new UpdateAccountStatusRequest { Status = form.Status });
        return RedirectToAction(nameof(Detail), new { id });
    }
}
