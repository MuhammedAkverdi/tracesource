using Bank.Api.Domain.Dtos;
using Bank.Api.Domain.Entities;
using Bank.Api.Services;
using Bank.Core.Controllers;
using Microsoft.AspNetCore.Mvc;

namespace Bank.Api.Controllers;

[Route("api/cards")]
public class CardsApiController : BaseApiController
{
    private readonly ICardService _cardService;
    private readonly ILogger<CardsApiController> _logger;

    public CardsApiController(ICardService cardService, ILogger<CardsApiController> logger)
    {
        _cardService = cardService;
        _logger = logger;
    }

    [HttpGet]
    public async Task<ActionResult<List<Card>>> GetAll()
    {
        _logger.LogInformation("API: GET /api/cards");
        var cards = await _cardService.GetAllCardsAsync();
        return Ok(cards);
    }

    [HttpGet("{id:int}")]
    public async Task<ActionResult<Card>> GetById(int id)
    {
        _logger.LogInformation("API: GET /api/cards/{Id}", id);
        var card = await _cardService.GetCardByIdAsync(id);
        if (card == null) return NotFound(new { error = "Card not found" });
        return Ok(card);
    }

    [HttpPost("{id:int}/limit")]
    [HttpPut("{id:int}/limit")]
    public async Task<ActionResult> UpdateLimit(int id, [FromBody] UpdateCardLimitDto dto)
    {
        _logger.LogInformation("API: POST /api/cards/{Id}/limit newLimit={Limit}", id, dto.NewLimit);
        var success = await _cardService.UpdateCardLimitAsync(id, dto.NewLimit);
        if (!success) return BadRequest(new { error = "Failed to update card limit" });
        return Ok(new { success = true, newLimit = dto.NewLimit });
    }

    [HttpPost("{id:int}/freeze")]
    public async Task<ActionResult> ToggleFreeze(int id)
    {
        _logger.LogInformation("API: POST /api/cards/{Id}/freeze", id);
        var success = await _cardService.ToggleFreezeCardAsync(id);
        if (!success) return BadRequest(new { error = "Failed to toggle card freeze status" });
        return Ok(new { success = true });
    }
}
