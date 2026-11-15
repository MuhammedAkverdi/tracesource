using Bank.Api.Domain.Dtos;
using Bank.Api.Domain.Entities;
using Bank.Api.Services;
using Bank.Core.Controllers;
using Microsoft.AspNetCore.Mvc;

namespace Bank.Api.Controllers;

[Route("api/accounts")]
public class AccountsApiController : BaseApiController
{
    private readonly IAccountService _accountService;
    private readonly ILogger<AccountsApiController> _logger;

    public AccountsApiController(IAccountService accountService, ILogger<AccountsApiController> logger)
    {
        _accountService = accountService;
        _logger = logger;
    }

    [HttpGet]
    public async Task<ActionResult<List<Account>>> GetAll()
    {
        _logger.LogInformation("API: GET /api/accounts");
        var accounts = await _accountService.GetAllAccountsAsync();
        return Ok(accounts);
    }

    [HttpGet("{id:int}")]
    public async Task<ActionResult<Account>> GetById(int id)
    {
        _logger.LogInformation("API: GET /api/accounts/{Id}", id);
        var account = await _accountService.GetAccountByIdAsync(id);
        if (account == null) return NotFound(new { error = "Account not found" });
        return Ok(account);
    }

    [HttpPost("{id:int}/status")]
    public async Task<ActionResult> UpdateStatus(int id, [FromBody] UpdateAccountStatusDto dto)
    {
        _logger.LogInformation("API: POST /api/accounts/{Id}/status newStatus={Status}", id, dto.Status);
        var success = await _accountService.UpdateAccountStatusAsync(id, dto.Status);
        if (!success) return BadRequest(new { error = "Failed to update account status" });
        return Ok(new { success = true });
    }
}
