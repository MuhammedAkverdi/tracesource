using System.Data;
using Dapper;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;
namespace Sube.Domain;
public class ProcedureService
{
    private readonly IConfiguration _configuration;
    public ProcedureService(IConfiguration configuration) { _configuration = configuration; }
    public async Task ExecuteAsync(int id, CancellationToken ct)
    {
        await using var connection = new SqlConnection(_configuration["GiseSql"]);
        await connection.OpenAsync(ct);
        var procedure = "ops.PostKumbaraJournal";
        await connection.ExecuteAsync(new CommandDefinition(procedure, new { Id = id },
            commandType: CommandType.StoredProcedure, cancellationToken: ct));
    }
}
