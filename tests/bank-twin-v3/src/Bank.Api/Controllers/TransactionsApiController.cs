using Bank.Api.Domain.Entities;
using Bank.Api.Services;
using Bank.Core.Controllers;
using Microsoft.AspNetCore.Mvc;

namespace Bank.Api.Controllers;

[Route("api/transactions")]
public class TransactionsApiController : BaseApiController
{
    private readonly ITransactionService _transactionService;
    private readonly ILogger<TransactionsApiController> _logger;

    public TransactionsApiController(ITransactionService transactionService, ILogger<TransactionsApiController> logger)
    {
        _transactionService = transactionService;
        _logger = logger;
    }

    [HttpGet]
    public async Task<ActionResult<List<Transaction>>> GetList([FromQuery] string? q, [FromQuery] string? type)
    {
        _logger.LogInformation("API: GET /api/transactions q={Query} type={Type}", q, type);
        var list = await _transactionService.GetTransactionsAsync(q, type);
        return Ok(list);
    }

    [HttpGet("{id:int}")]
    public async Task<ActionResult<Transaction>> GetById(int id)
    {
        _logger.LogInformation("API: GET /api/transactions/{Id}", id);
        var tx = await _transactionService.GetTransactionByIdAsync(id);
        if (tx == null) return NotFound(new { error = "Transaction not found" });
        return Ok(tx);
    }

    [HttpGet("account/{accountId:int}")]
    public async Task<ActionResult<List<Transaction>>> GetByAccountId(int accountId)
    {
        _logger.LogInformation("API: GET /api/transactions/account/{AccountId}", accountId);
        var list = await _transactionService.GetByAccountIdAsync(accountId);
        return Ok(list);
    }
}
