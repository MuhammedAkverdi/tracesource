using BankTwin.Domain.Services;
using BankTwin.Models;
using Microsoft.AspNetCore.Mvc;

namespace BankTwin.Controllers;

public sealed class HomeController : Controller
{
    private const int PageSize = 6;

    private static readonly string[] AccountTypes = { "Vadesiz", "Vadeli", "Kredi" };

    private readonly IAccountService _accountService;

    public HomeController(IAccountService accountService)
    {
        _accountService = accountService;
    }

    [HttpGet]
    public async Task<IActionResult> Index(string? type, int page = 1, CancellationToken cancellationToken = default)
    {
        var accounts = await _accountService.GetAccountsPageAsync(type, page, PageSize, cancellationToken);
        return View(new AccountListViewModel
        {
            Accounts = accounts,
            SelectedType = string.IsNullOrWhiteSpace(type) ? null : type.Trim(),
            AccountTypes = AccountTypes
        });
    }
}
