using Bank.Api.Domain.Dtos;
using Bank.Api.Domain.Entities;
using Bank.Api.Services;
using Bank.Core.Controllers;
using Microsoft.AspNetCore.Mvc;

namespace Bank.Api.Controllers;

[Route("api/transfers")]
public class TransfersApiController : BaseApiController
{
    private readonly ITransferService _transferService;
    private readonly ILogger<TransfersApiController> _logger;

    public TransfersApiController(ITransferService transferService, ILogger<TransfersApiController> logger)
    {
        _transferService = transferService;
        _logger = logger;
    }

    [HttpGet("templates")]
    public async Task<ActionResult<List<TransferTemplate>>> GetTemplates()
    {
        _logger.LogInformation("API: GET /api/transfers/templates");
        var templates = await _transferService.GetTemplatesAsync();
        return Ok(templates);
    }

    [HttpPost]
    public async Task<ActionResult> CreateTransfer([FromBody] CreateTransferDto dto)
    {
        _logger.LogInformation("API: POST /api/transfers from account {SourceAccountId} to {TargetIban} amount {Amount}", 
            dto.SourceAccountId, dto.TargetIban, dto.Amount);

        var success = await _transferService.ProcessTransferAsync(
            dto.SourceAccountId,
            dto.TargetIban,
            dto.TargetRecipient,
            dto.Amount,
            dto.Description);

        if (!success)
        {
            return BadRequest(new { error = "Transfer failed. Insufficient funds or invalid account." });
        }

        return Ok(new { success = true, message = "Transfer completed successfully." });
    }
}
