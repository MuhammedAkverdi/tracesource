using BankTwin.Domain.Entities;
using BankTwin.Domain.Services;
using Microsoft.AspNetCore.Mvc;

namespace BankTwin.ViewComponents;

public sealed class AccountSummaryViewComponent : ViewComponent
{
    private readonly IAccountService _accountService;

    public AccountSummaryViewComponent(IAccountService accountService)
    {
        _accountService = accountService;
    }

    public async Task<IViewComponentResult> InvokeAsync(int accountId)
    {
        var account = await _accountService.GetAccountAsync(accountId, HttpContext.RequestAborted);
        if (account is null)
        {
            return Content("Hesap bulunamadı.");
        }

        return View(account);
    }
}
