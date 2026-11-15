using BankTwin.Domain.Data;
using BankTwin.Domain.Models;
using System.Data;
using Microsoft.Data.SqlClient;

namespace BankTwin.Domain.Repositories;

public sealed class TransferRepository : ITransferRepository
{
    private readonly ISqlConnectionFactory _connectionFactory;
    private readonly ISqlGateway _gateway;

    public TransferRepository(ISqlConnectionFactory connectionFactory, ISqlGateway gateway)
    {
        _connectionFactory = connectionFactory;
        _gateway = gateway;
    }

    public async Task<TransferReceipt?> InsertAsync(int fromAccountId, string targetAccountNumber, decimal amount, decimal fee, string currency, string description, CancellationToken cancellationToken)
    {
        using var connection = _connectionFactory.Create();
        using var command = connection.CreateCommand();
        command.CommandText = StoredProcedures.TransferInsert;
        command.CommandType = CommandType.StoredProcedure;
        command.Parameters.Add(new SqlParameter("@FromAccountId", SqlDbType.Int) { Value = fromAccountId });
        command.Parameters.Add(new SqlParameter("@TargetAccountNumber", SqlDbType.NVarChar, 16) { Value = targetAccountNumber });
        command.Parameters.Add(new SqlParameter("@Amount", SqlDbType.Decimal) { Value = amount });
        command.Parameters.Add(new SqlParameter("@Fee", SqlDbType.Decimal) { Value = fee });
        command.Parameters.Add(new SqlParameter("@Currency", SqlDbType.NVarChar, 3) { Value = currency });
        command.Parameters.Add(new SqlParameter("@Description", SqlDbType.NVarChar, 140) { Value = (object?)description ?? DBNull.Value });
        command.Parameters.Add(new SqlParameter("@NewTransferId", SqlDbType.Int) { Direction = ParameterDirection.Output });
        command.Parameters.Add(new SqlParameter("@Reference", SqlDbType.NVarChar, 32) { Direction = ParameterDirection.Output });

        var affected = await _gateway.ExecuteNonQueryAsync(command, cancellationToken);
        if (affected == 0)
        {
            return null;
        }

        var transferId = command.Parameters["@NewTransferId"].Value is int id ? id : 0;
        var reference = Convert.ToString(command.Parameters["@Reference"].Value) ?? string.Empty;
        return new TransferReceipt(transferId, reference);
    }
}
