using BankTwin.Domain.Entities;

namespace BankTwin.Domain.Repositories;

public interface ITransferTemplateRepository
{
    Task<IReadOnlyList<TransferTemplate>> GetAllAsync(CancellationToken cancellationToken);
}
