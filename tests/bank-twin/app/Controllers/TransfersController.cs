using BankTwin.Domain.Models;
using BankTwin.Domain.Services;
using BankTwin.Models;
using Microsoft.AspNetCore.Mvc;

namespace BankTwin.Controllers;

[Route("transfers")]
public sealed class TransfersController : Controller
{
    private const int SourceAccountsPageSize = 24;

    private readonly ITransferService _transferService;
    private readonly IAccountService _accountService;

    public TransfersController(ITransferService transferService, IAccountService accountService)
    {
        _transferService = transferService;
        _accountService = accountService;
    }

    [HttpGet("")]
    public async Task<IActionResult> Index(CancellationToken cancellationToken)
    {
        return View(await BuildViewModelAsync(new TransferCommand(), cancellationToken));
    }

    [HttpPost("")]
    [ValidateAntiForgeryToken]
    public async Task<IActionResult> Index(TransferCommand command, CancellationToken cancellationToken)
    {
        if (!ModelState.IsValid)
        {
            return View(await BuildViewModelAsync(command, cancellationToken));
        }

        var result = await _transferService.ExecuteAsync(command, cancellationToken);
        if (!result.Succeeded)
        {
            ModelState.AddModelError(string.Empty, result.Message);
            return View(await BuildViewModelAsync(command, cancellationToken));
        }

        TempData["TransferMessage"] = result.Message;
        return RedirectToAction("Detail", "Accounts", new { id = command.FromAccountId });
    }

    [HttpGet("templates")]
    public async Task<IActionResult> Templates(CancellationToken cancellationToken)
    {
        var templates = await _transferService.GetTemplatesAsync(cancellationToken);
        return Json(templates.Select(template => new
        {
            templateId = template.TemplateId,
            title = template.Title,
            targetAccountNumber = template.TargetAccountNumber,
            defaultAmount = template.DefaultAmount,
            currency = template.Currency
        }));
    }

    private async Task<TransferPageViewModel> BuildViewModelAsync(TransferCommand command, CancellationToken cancellationToken)
    {
        var sourceAccounts = await _accountService.GetAccountsPageAsync(null, 1, SourceAccountsPageSize, cancellationToken);
        return new TransferPageViewModel
        {
            SourceAccounts = sourceAccounts.Items.Where(account => account.Status == "Active").ToList(),
            Command = command
        };
    }
}
