using Microsoft.Data.SqlClient;

namespace BankTwin.Domain.Data;

public interface ISqlGateway
{
    Task<SqlResultSet> ExecuteReaderAsync(SqlCommand command, CancellationToken cancellationToken = default);

    Task<int> ExecuteNonQueryAsync(SqlCommand command, CancellationToken cancellationToken = default);
}

public sealed class SqlResultSet
{
    public static readonly SqlResultSet Empty = new(Array.Empty<SqlRow>());

    public SqlResultSet(IReadOnlyList<SqlRow> rows)
    {
        Rows = rows;
    }

    public IReadOnlyList<SqlRow> Rows { get; }

    public int Count => Rows.Count;
}

public sealed class SqlRow
{
    private readonly IReadOnlyDictionary<string, object?> _values;

    public SqlRow(IReadOnlyDictionary<string, object?> values)
    {
        _values = values;
    }

    public bool HasColumn(string column) => _values.ContainsKey(column);

    public int GetInt32(string column) => Convert.ToInt32(this[column]);

    public long GetInt64(string column) => Convert.ToInt64(this[column]);

    public string GetString(string column) => Convert.ToString(this[column]) ?? string.Empty;

    public decimal GetDecimal(string column) => Convert.ToDecimal(this[column]);

    public DateTime GetDateTime(string column) => Convert.ToDateTime(this[column]);

    public object? this[string column] => _values.TryGetValue(column, out var value) ? value : null;
}
