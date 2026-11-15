using Bank.Core.Models;
using Bank.Core.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;

namespace Bank.Core.ViewComponents;

public class MenuViewComponent : ViewComponent
{
    public IViewComponentResult Invoke(string? activeMenu = null)
    {
        var items = new List<MenuItemViewModel>
        {
            new() { Title = "Genel Bakış", Controller = "Dashboard", Action = "Index", RouteUrl = "/dashboard", Icon = "bi-house", IsActive = activeMenu == "Dashboard" },
            new() { Title = "Hesaplarım", Controller = "Accounts", Action = "Index", RouteUrl = "/accounts", Icon = "bi-wallet2", IsActive = activeMenu == "Accounts" },
            new() { Title = "Para Transferi", Controller = "Transfers", Action = "Index", RouteUrl = "/transfers", Icon = "bi-arrow-left-right", IsActive = activeMenu == "Transfers" },
            new() { Title = "Kartlarım", Controller = "Cards", Action = "Index", RouteUrl = "/cards", Icon = "bi-credit-card", IsActive = activeMenu == "Cards" },
            new() { Title = "Hesap Hareketleri", Controller = "Transactions", Action = "Index", RouteUrl = "/transactions", Icon = "bi-clock-history", IsActive = activeMenu == "Transactions" }
        };

        return View(items);
    }
}

public class NotificationAlertsViewComponent : ViewComponent
{
    public IViewComponentResult Invoke()
    {
        var alerts = new List<NotificationItemViewModel>
        {
            new() { Id = 1, Title = "Güvenlik Uyarısı", Message = "Yeni cihazdan giriş tespit edilmedi. Sisteminiz güvende.", Variant = "info" },
            new() { Id = 2, Title = "Transfer Hatırlatması", Message = "Kira transferinizin vadesine 3 gün kaldı.", Variant = "warning" }
        };
        return View(alerts);
    }
}

public class AccountSummaryViewComponent : ViewComponent
{
    private readonly IAccountSummaryProvider? _summaryProvider;

    public AccountSummaryViewComponent(IServiceProvider sp)
    {
        _summaryProvider = sp.GetService<IAccountSummaryProvider>();
    }

    public async Task<IViewComponentResult> InvokeAsync()
    {
        if (_summaryProvider != null)
        {
            var summary = await _summaryProvider.GetAccountSummaryAsync();
            ViewBag.TotalTryBalance = summary.TotalTryBalance;
            ViewBag.AccountCount = summary.AccountCount;
        }
        else
        {
            ViewBag.TotalTryBalance = 195750.50m;
            ViewBag.AccountCount = 3;
        }
        return View();
    }
}
