using BankTwin.Domain.Data;
using BankTwin.Domain.Entities;
using BankTwin.Domain.Models;
using System.Data;
using Microsoft.Data.SqlClient;

namespace BankTwin.Domain.Repositories;

public sealed class TransactionRepository : ITransactionRepository
{
    private readonly ISqlConnectionFactory _connectionFactory;
    private readonly ISqlGateway _gateway;

    public TransactionRepository(ISqlConnectionFactory connectionFactory, ISqlGateway gateway)
    {
        _connectionFactory = connectionFactory;
        _gateway = gateway;
    }

    public async Task<PagedResult<Transaction>> GetByAccountAsync(int accountId, string? direction, int page, int pageSize, CancellationToken cancellationToken)
    {
        using var connection = _connectionFactory.Create();
        using var command = connection.CreateCommand();
        command.CommandText = StoredProcedures.TransactionGetByAccount;
        command.CommandType = CommandType.StoredProcedure;
        command.Parameters.Add(new SqlParameter("@AccountId", SqlDbType.Int) { Value = accountId });
        command.Parameters.Add(new SqlParameter("@Direction", SqlDbType.NVarChar, 16) { Value = (object?)direction ?? DBNull.Value });
        command.Parameters.Add(new SqlParameter("@Page", SqlDbType.Int) { Value = page });
        command.Parameters.Add(new SqlParameter("@PageSize", SqlDbType.Int) { Value = pageSize });
        command.Parameters.Add(new SqlParameter("@TotalCount", SqlDbType.Int) { Direction = ParameterDirection.Output });

        var resultSet = await _gateway.ExecuteReaderAsync(command, cancellationToken);
        var items = resultSet.Rows.Select(ToEntity).ToList();
        var totalCount = command.Parameters["@TotalCount"].Value is int total ? total : items.Count;
        return new PagedResult<Transaction>(items, page, pageSize, totalCount);
    }

    private static Transaction ToEntity(SqlRow row) => new()
    {
        TransactionId = row.GetInt32("TransactionId"),
        AccountId = row.GetInt32("AccountId"),
        Direction = row.GetString("Direction"),
        Channel = row.GetString("Channel"),
        Amount = row.GetDecimal("Amount"),
        Currency = row.GetString("Currency"),
        Counterparty = row.GetString("Counterparty"),
        Description = row.GetString("Description"),
        TransactionDate = row.GetDateTime("TransactionDate")
    };
}
