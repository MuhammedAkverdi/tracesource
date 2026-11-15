using Bank.Api.Domain.Entities;
using Bank.Api.Services;
using Bank.Core.Controllers;
using Microsoft.AspNetCore.Mvc;

namespace Bank.Api.Controllers;

[Route("api/customers")]
public class CustomersApiController : BaseApiController
{
    private readonly ICustomerService _customerService;

    public CustomersApiController(ICustomerService customerService)
    {
        _customerService = customerService;
    }

    [HttpGet]
    public async Task<ActionResult<List<Customer>>> GetAll()
    {
        var customers = await _customerService.GetAllCustomersAsync();
        return Ok(customers);
    }

    [HttpGet("{id:int}")]
    public async Task<ActionResult<Customer>> GetById(int id)
    {
        var customer = await _customerService.GetCustomerByIdAsync(id);
        if (customer == null) return NotFound(new { error = "Customer not found" });
        return Ok(customer);
    }
}
