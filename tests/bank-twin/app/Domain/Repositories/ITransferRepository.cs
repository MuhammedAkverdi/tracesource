using BankTwin.Domain.Models;

namespace BankTwin.Domain.Repositories;

public interface ITransferRepository
{
    Task<TransferReceipt?> InsertAsync(int fromAccountId, string targetAccountNumber, decimal amount, decimal fee, string currency, string description, CancellationToken cancellationToken);
}
