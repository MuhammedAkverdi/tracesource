using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;

namespace BankTwin.Domain.Services;

public interface ITransferService
{
    Task<IReadOnlyList<TransferTemplate>> GetTemplatesAsync(CancellationToken cancellationToken);

    Task<TransferResult> ExecuteAsync(TransferCommand command, CancellationToken cancellationToken);

    decimal CalculateFee(decimal amount);
}
