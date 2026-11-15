using Microsoft.AspNetCore.Mvc;
using ObserveBank.Api.Services;

namespace ObserveBank.Api.Controllers;

public sealed record TransferCommandDto(int FromAccountId, int ToAccountId, decimal Amount);
public sealed record StatementQueryDto(int AccountId);

[ApiController]
[Route("api/bank")]
public sealed class BankApiController : ControllerBase
{
    private readonly IBankLedgerService _service;

    public BankApiController(IBankLedgerService service)
    {
        _service = service;
    }

    [HttpGet("accounts/{id}/balance")]
    public async Task<IActionResult> GetBalance(int id)
    {
        var result = await _service.GetAccountBalanceAsync(id);
        return Ok(result);
    }

    [HttpPost("transfers")]
    public async Task<IActionResult> CreateTransfer([FromBody] TransferCommandDto command)
    {
        var result = await _service.ExecuteTransferAsync(command.FromAccountId, command.ToAccountId, command.Amount);
        return Ok(result);
    }

    [HttpPost("statements")]
    public async Task<IActionResult> GetStatement([FromBody] StatementQueryDto query)
    {
        var result = await _service.GetStatementWithLedgerAsync(query.AccountId);
        return Ok(result);
    }

    [HttpPost("audit-check")]
    public async Task<IActionResult> RunAuditCheck([FromQuery] string mode = "compliance", [FromQuery] int accountId = 101)
    {
        var result = await _service.RunConditionalAuditAsync(mode, accountId);
        return Ok(result);
    }

    [HttpGet("static-report")]
    public async Task<IActionResult> GetStaticReport()
    {
        var result = await _service.GetStaticReportAsync();
        return Ok(result);
    }
}
