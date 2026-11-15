using BankTwin.Domain.Entities;

namespace BankTwin.Domain.Repositories;

public interface ICustomerRepository
{
    Task<IReadOnlyList<Customer>> SearchAsync(string? term, CancellationToken cancellationToken);

    Task<Customer?> GetAsync(int customerId, CancellationToken cancellationToken);
}
