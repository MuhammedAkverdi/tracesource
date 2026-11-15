using Bank.Core.Controllers;
using Bank.Web.Services;
using Microsoft.AspNetCore.Mvc;

namespace Bank.Web.Controllers;

[Route("cards")]
public class CardsController : BaseController
{
    private readonly IBankApi _apiClient;

    public CardsController(IBankApi apiClient)
    {
        _apiClient = apiClient;
    }

    [HttpGet("")]
    public async Task<IActionResult> Index()
    {
        var cards = await _apiClient.GetCardsAsync();
        return View(cards);
    }

    [HttpGet("{id:int}")]
    public async Task<IActionResult> Details(int id)
    {
        var card = await _apiClient.GetCardByIdAsync(id);
        if (card == null) return NotFound();
        return View(card);
    }

    [HttpPost("{id:int}/limit")]
    public async Task<IActionResult> UpdateLimit(int id, [FromForm] decimal limit)
    {
        await _apiClient.UpdateCardLimitAsync(id, new UpdateCardLimitRequest { NewLimit = limit });
        return RedirectToAction(nameof(Details), new { id });
    }

    [HttpPost("{id:int}/freeze")]
    public async Task<IActionResult> Freeze(int id)
    {
        await _apiClient.ToggleFreezeCardAsync(id);
        return RedirectToAction(nameof(Details), new { id });
    }
}
