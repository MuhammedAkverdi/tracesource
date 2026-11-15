using BankTwin.Domain.Services;
using BankTwin.Models;
using Microsoft.AspNetCore.Mvc;

namespace BankTwin.Controllers;

[Route("accounts")]
public sealed class AccountsController : Controller
{
    private const int PageSize = 5;

    private readonly IAccountService _accountService;
    private readonly ICustomerService _customerService;
    private readonly ITransactionService _transactionService;

    public AccountsController(
        IAccountService accountService,
        ICustomerService customerService,
        ITransactionService transactionService)
    {
        _accountService = accountService;
        _customerService = customerService;
        _transactionService = transactionService;
    }

    [HttpGet("{id:int}")]
    public async Task<IActionResult> Detail(int id, CancellationToken cancellationToken)
    {
        var account = await _accountService.GetAccountAsync(id, cancellationToken);
        if (account is null)
        {
            return NotFound();
        }

        var customer = await _customerService.GetCustomerAsync(account.CustomerId, cancellationToken);
        return View(new AccountDetailViewModel { Account = account, Customer = customer });
    }

    [HttpGet("{id:int}/transactions")]
    public async Task<IActionResult> Transactions(int id, string? direction, int page = 1, CancellationToken cancellationToken = default)
    {
        var account = await _accountService.GetAccountAsync(id, cancellationToken);
        if (account is null)
        {
            return NotFound();
        }

        var history = await _transactionService.GetHistoryAsync(id, direction, page, PageSize, cancellationToken);
        return PartialView("_TransactionHistory", new TransactionHistoryViewModel
        {
            AccountId = id,
            Direction = string.IsNullOrWhiteSpace(direction) ? null : direction.Trim(),
            History = history
        });
    }

    [HttpGet("{id:int}/statement")]
    public async Task<IActionResult> Statement(int id, CancellationToken cancellationToken)
    {
        var statement = await _transactionService.GetStatementAsync(id, cancellationToken);
        return statement is null ? NotFound() : Json(statement);
    }
}
