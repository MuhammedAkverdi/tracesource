using Bank.Web.Models;
using Bank.Web.Services;
using Microsoft.AspNetCore.Mvc;

namespace Bank.Web.Controllers;

[Route("transfers")]
public class TransfersController : Controller
{
    private readonly IBankApiClient _apiClient;

    public TransfersController(IBankApiClient apiClient)
    {
        _apiClient = apiClient;
    }

    [HttpGet("")]
    public async Task<IActionResult> Index([FromQuery] int? template)
    {
        var accounts = await _apiClient.GetAccountsAsync();
        var templates = await _apiClient.GetTransferTemplatesAsync();

        var vm = new TransferPageViewModel
        {
            Accounts = accounts,
            Templates = templates,
            SelectedTemplateId = template
        };

        if (template.HasValue)
        {
            var t = templates.FirstOrDefault(x => x.Id == template.Value);
            if (t != null)
            {
                vm.TargetIban = t.TargetIban;
                vm.TargetRecipient = t.TargetRecipient;
                vm.Amount = t.DefaultAmount;
            }
        }

        return View(vm);
    }

    [HttpGet("create")]
    public async Task<IActionResult> Create([FromQuery] int? template)
    {
        return await Index(template);
    }

    [HttpPost("create")]
    public async Task<IActionResult> Create([FromForm] TransferSubmitModel model)
    {
        var success = await _apiClient.CreateTransferAsync(
            model.SourceAccountId,
            model.TargetIban,
            model.TargetRecipient,
            model.Amount,
            model.Description);

        if (!success)
        {
            TempData["ErrorMessage"] = "Transfer gerçekleştirilemedi. Bakiye yetersiz veya hesap geçersiz.";
            return RedirectToAction(nameof(Index));
        }

        TempData["SuccessMessage"] = "Transfer başarıyla tamamlandı.";
        return RedirectToAction(nameof(Index));
    }

    [HttpPost("quick")]
    public async Task<IActionResult> QuickTransfer([FromForm] QuickTransferSubmitModel model)
    {
        await _apiClient.CreateTransferAsync(
            model.SourceAccountId,
            model.TargetIban,
            model.TargetRecipient,
            model.Amount,
            "Hızlı Transfer");

        return RedirectToAction("Index", "Dashboard");
    }
}
