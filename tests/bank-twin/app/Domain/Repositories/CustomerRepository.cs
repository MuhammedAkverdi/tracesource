using BankTwin.Domain.Data;
using BankTwin.Domain.Entities;
using System.Data;
using Microsoft.Data.SqlClient;

namespace BankTwin.Domain.Repositories;

public sealed class CustomerRepository : ICustomerRepository
{
    private readonly ISqlConnectionFactory _connectionFactory;
    private readonly ISqlGateway _gateway;

    public CustomerRepository(ISqlConnectionFactory connectionFactory, ISqlGateway gateway)
    {
        _connectionFactory = connectionFactory;
        _gateway = gateway;
    }

    public async Task<IReadOnlyList<Customer>> SearchAsync(string? term, CancellationToken cancellationToken)
    {
        using var connection = _connectionFactory.Create();
        using var command = connection.CreateCommand();
        command.CommandText = StoredProcedures.CustomerSearch;
        command.CommandType = CommandType.StoredProcedure;
        command.Parameters.Add(new SqlParameter("@Query", SqlDbType.NVarChar, 64) { Value = (object?)term ?? DBNull.Value });

        var resultSet = await _gateway.ExecuteReaderAsync(command, cancellationToken);
        return resultSet.Rows.Select(ToEntity).ToList();
    }

    public async Task<Customer?> GetAsync(int customerId, CancellationToken cancellationToken)
    {
        using var connection = _connectionFactory.Create();
        using var command = connection.CreateCommand();
        command.CommandText = StoredProcedures.CustomerGetById;
        command.CommandType = CommandType.StoredProcedure;
        command.Parameters.Add(new SqlParameter("@CustomerId", SqlDbType.Int) { Value = customerId });

        var resultSet = await _gateway.ExecuteReaderAsync(command, cancellationToken);
        var row = resultSet.Rows.FirstOrDefault();
        return row is null ? null : ToEntity(row);
    }

    private static Customer ToEntity(SqlRow row) => new()
    {
        CustomerId = row.GetInt32("CustomerId"),
        CustomerNumber = row.GetString("CustomerNumber"),
        FullName = row.GetString("FullName"),
        Segment = row.GetString("Segment"),
        City = row.GetString("City"),
        JoinedAt = row.GetDateTime("JoinedAt")
    };
}
