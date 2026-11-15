using BankTwin.Domain.Data;
using BankTwin.Domain.Entities;
using System.Data;
using Microsoft.Data.SqlClient;

namespace BankTwin.Domain.Repositories;

public sealed class TransferTemplateRepository : ITransferTemplateRepository
{
    private readonly ISqlConnectionFactory _connectionFactory;
    private readonly ISqlGateway _gateway;

    public TransferTemplateRepository(ISqlConnectionFactory connectionFactory, ISqlGateway gateway)
    {
        _connectionFactory = connectionFactory;
        _gateway = gateway;
    }

    public async Task<IReadOnlyList<TransferTemplate>> GetAllAsync(CancellationToken cancellationToken)
    {
        using var connection = _connectionFactory.Create();
        using var command = connection.CreateCommand();
        command.CommandText = StoredProcedures.TransferTemplateGetAll;
        command.CommandType = CommandType.StoredProcedure;

        var resultSet = await _gateway.ExecuteReaderAsync(command, cancellationToken);
        return resultSet.Rows.Select(ToEntity).ToList();
    }

    private static TransferTemplate ToEntity(SqlRow row) => new()
    {
        TemplateId = row.GetInt32("TemplateId"),
        CustomerId = row.GetInt32("CustomerId"),
        Title = row.GetString("Title"),
        TargetAccountNumber = row.GetString("TargetAccountNumber"),
        DefaultAmount = row.GetDecimal("DefaultAmount"),
        Currency = row.GetString("Currency")
    };
}
