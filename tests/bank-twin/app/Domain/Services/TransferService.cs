using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;
using BankTwin.Domain.Repositories;

namespace BankTwin.Domain.Services;

public sealed class TransferService : ITransferService
{
    private const decimal FeeRate = 0.001m;
    private const decimal MinimumFee = 1.5m;
    private const decimal MaximumFee = 25m;

    private readonly ITransferRepository _transferRepository;
    private readonly ITransferTemplateRepository _transferTemplateRepository;
    private readonly IAccountService _accountService;

    public TransferService(
        ITransferRepository transferRepository,
        ITransferTemplateRepository transferTemplateRepository,
        IAccountService accountService)
    {
        _transferRepository = transferRepository;
        _transferTemplateRepository = transferTemplateRepository;
        _accountService = accountService;
    }

    public Task<IReadOnlyList<TransferTemplate>> GetTemplatesAsync(CancellationToken cancellationToken) =>
        _transferTemplateRepository.GetAllAsync(cancellationToken);

    public decimal CalculateFee(decimal amount) =>
        Math.Round(Math.Clamp(amount * FeeRate, MinimumFee, MaximumFee), 2);

    public async Task<TransferResult> ExecuteAsync(TransferCommand command, CancellationToken cancellationToken)
    {
        if (command.Amount <= 0m)
        {
            return Refused("Tutar 0'dan büyük olmalıdır.");
        }

        var source = await _accountService.GetAccountAsync(command.FromAccountId, cancellationToken);
        if (source is null)
        {
            return Refused("Kaynak hesap bulunamadı.");
        }

        if (source.Status != "Active")
        {
            return Refused("Kaynak hesap aktif durumda değil.");
        }

        if (source.AccountNumber == command.TargetAccountNumber)
        {
            return Refused("Aynı hesaba transfer yapılamaz.");
        }

        var fee = CalculateFee(command.Amount);
        if (source.Balance < command.Amount + fee)
        {
            return Refused("Hesapta yeterli bakiye bulunmuyor.");
        }

        var receipt = await _transferRepository.InsertAsync(
            command.FromAccountId,
            command.TargetAccountNumber,
            command.Amount,
            fee,
            source.Currency,
            command.Description,
            cancellationToken);

        if (receipt is null)
        {
            return Refused("Transfer kaydı oluşturulamadı.");
        }

        return new TransferResult
        {
            Succeeded = true,
            TransferId = receipt.TransferId,
            Reference = receipt.Reference,
            Message = $"Transfer tamamlandı. Referans: {receipt.Reference}"
        };
    }

    private static TransferResult Refused(string message) => new()
    {
        Succeeded = false,
        Message = message
    };
}
