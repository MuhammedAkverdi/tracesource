using BankTwin.Domain.Services;
using BankTwin.Models;
using Microsoft.AspNetCore.Mvc;

namespace BankTwin.Controllers;

public sealed class CustomersController : Controller
{
    private readonly ICustomerService _customerService;
    private readonly IAccountService _accountService;

    public CustomersController(ICustomerService customerService, IAccountService accountService)
    {
        _customerService = customerService;
        _accountService = accountService;
    }

    [HttpGet]
    public IActionResult Index() => View();

    [HttpGet]
    public async Task<IActionResult> Search(string? q, CancellationToken cancellationToken)
    {
        var customers = await _customerService.SearchAsync(q, cancellationToken);
        return Json(customers.Select(customer => new
        {
            customerId = customer.CustomerId,
            customerNumber = customer.CustomerNumber,
            fullName = customer.FullName,
            segment = customer.Segment,
            city = customer.City
        }));
    }

    [HttpGet]
    public async Task<IActionResult> All(CancellationToken cancellationToken)
    {
        var customers = await _customerService.SearchAsync(null, cancellationToken);
        return Json(customers.Select(customer => new
        {
            customerId = customer.CustomerId,
            customerNumber = customer.CustomerNumber,
            fullName = customer.FullName,
            segment = customer.Segment,
            city = customer.City
        }));
    }

    [HttpGet]
    public async Task<IActionResult> Details(int id, CancellationToken cancellationToken)
    {
        var customer = await _customerService.GetCustomerAsync(id, cancellationToken);
        if (customer is null)
        {
            return NotFound();
        }

        var accounts = await _accountService.GetAccountsByCustomerAsync(id, cancellationToken);
        return View(new CustomerDetailsViewModel { Customer = customer, Accounts = accounts });
    }
}
