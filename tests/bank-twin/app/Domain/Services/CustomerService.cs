using BankTwin.Domain.Entities;
using BankTwin.Domain.Repositories;

namespace BankTwin.Domain.Services;

public sealed class CustomerService : ICustomerService
{
    private readonly ICustomerRepository _customerRepository;

    public CustomerService(ICustomerRepository customerRepository)
    {
        _customerRepository = customerRepository;
    }

    public Task<IReadOnlyList<Customer>> SearchAsync(string? term, CancellationToken cancellationToken)
    {
        var normalizedTerm = string.IsNullOrWhiteSpace(term) ? null : term.Trim();
        return _customerRepository.SearchAsync(normalizedTerm, cancellationToken);
    }

    public Task<Customer?> GetCustomerAsync(int customerId, CancellationToken cancellationToken) =>
        _customerRepository.GetAsync(customerId, cancellationToken);
}
