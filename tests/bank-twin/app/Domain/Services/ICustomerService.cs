using BankTwin.Domain.Entities;

namespace BankTwin.Domain.Services;

public interface ICustomerService
{
    Task<IReadOnlyList<Customer>> SearchAsync(string? term, CancellationToken cancellationToken);

    Task<Customer?> GetCustomerAsync(int customerId, CancellationToken cancellationToken);
}
