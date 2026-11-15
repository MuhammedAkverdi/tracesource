using BankTwin.Domain.Data;
using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;
using System.Data;
using Microsoft.Data.SqlClient;

namespace BankTwin.Domain.Repositories;

public sealed class AccountRepository : IAccountRepository
{
    private readonly ISqlConnectionFactory _connectionFactory;
    private readonly ISqlGateway _gateway;

    public AccountRepository(ISqlConnectionFactory connectionFactory, ISqlGateway gateway)
    {
        _connectionFactory = connectionFactory;
        _gateway = gateway;
    }

    public async Task<PagedResult<Account>> GetPagedAsync(string? accountType, int page, int pageSize, CancellationToken cancellationToken)
    {
        using var connection = _connectionFactory.Create();
        using var command = connection.CreateCommand();
        command.CommandText = StoredProcedures.AccountGetPaged;
        command.CommandType = CommandType.StoredProcedure;
        command.Parameters.Add(new SqlParameter("@AccountType", SqlDbType.NVarChar, 32) { Value = (object?)accountType ?? DBNull.Value });
        command.Parameters.Add(new SqlParameter("@Page", SqlDbType.Int) { Value = page });
        command.Parameters.Add(new SqlParameter("@PageSize", SqlDbType.Int) { Value = pageSize });
        command.Parameters.Add(new SqlParameter("@TotalCount", SqlDbType.Int) { Direction = ParameterDirection.Output });

        var resultSet = await _gateway.ExecuteReaderAsync(command, cancellationToken);
        var items = resultSet.Rows.Select(ToEntity).ToList();
        var totalCount = command.Parameters["@TotalCount"].Value is int total ? total : items.Count;
        return new PagedResult<Account>(items, page, pageSize, totalCount);
    }

    public async Task<Account?> GetAsync(int accountId, CancellationToken cancellationToken)
    {
        using var connection = _connectionFactory.Create();
        using var command = connection.CreateCommand();
        command.CommandText = StoredProcedures.AccountGetById;
        command.CommandType = CommandType.StoredProcedure;
        command.Parameters.Add(new SqlParameter("@AccountId", SqlDbType.Int) { Value = accountId });

        var resultSet = await _gateway.ExecuteReaderAsync(command, cancellationToken);
        var row = resultSet.Rows.FirstOrDefault();
        return row is null ? null : ToEntity(row);
    }

    public async Task<IReadOnlyList<Account>> GetByCustomerAsync(int customerId, CancellationToken cancellationToken)
    {
        using var connection = _connectionFactory.Create();
        using var command = connection.CreateCommand();
        command.CommandText = StoredProcedures.AccountGetByCustomer;
        command.CommandType = CommandType.StoredProcedure;
        command.Parameters.Add(new SqlParameter("@CustomerId", SqlDbType.Int) { Value = customerId });

        var resultSet = await _gateway.ExecuteReaderAsync(command, cancellationToken);
        return resultSet.Rows.Select(ToEntity).ToList();
    }

    private static Account ToEntity(SqlRow row) => new()
    {
        AccountId = row.GetInt32("AccountId"),
        CustomerId = row.GetInt32("CustomerId"),
        AccountNumber = row.GetString("AccountNumber"),
        AccountType = row.GetString("AccountType"),
        Currency = row.GetString("Currency"),
        Balance = row.GetDecimal("Balance"),
        Status = row.GetString("Status"),
        BranchCode = row.GetString("BranchCode"),
        OpenedAt = row.GetDateTime("OpenedAt")
    };
}
