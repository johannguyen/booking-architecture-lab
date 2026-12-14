using System.Data;
using Microsoft.Data.SqlClient;

public sealed class SqlDatabase(string connectionString)
{
    public async Task<T> Use<T>(Func<SqlConnection, Task<T>> work, CancellationToken ct)
    {
        await using var c = new SqlConnection(connectionString);
        await c.OpenAsync(ct);
        return await work(c);
    }

    public Task<T> Write<T>(Func<SqlConnection, SqlTransaction, Task<T>> work, CancellationToken ct) =>
        Use(async c =>
        {
            await using var t = (SqlTransaction)await c.BeginTransactionAsync(ct);
            var result = await work(c,t);
            await t.CommitAsync(ct);
            return result;
        }, ct);

    // Locks are owned by the SQL transaction and coordinate across service replicas.
    public static Task<int> Lock(SqlConnection c, SqlTransaction t, string resource, CancellationToken ct) =>
        Execute(c, t, """
            DECLARE @result int;
            EXEC @result = sp_getapplock @Resource=@resource, @LockMode='Exclusive',
                @LockOwner='Transaction', @LockTimeout=3000;
            IF @result < 0 THROW 51000, 'Could not acquire the resource lock.', 1;
            """, ct, ("@resource", resource));

    public static async Task LockPair(SqlConnection c, SqlTransaction t, string kind, string a, string b, CancellationToken ct)
    {
        if (string.CompareOrdinal(a, b) > 0) (a, b) = (b, a);
        await Lock(c, t, kind + a, ct);
        if (a != b) await Lock(c, t, kind + b, ct);
    }

    private static SqlCommand Command(SqlConnection c, SqlTransaction? t, string sql,
        (string Name, object Value)[] parameters)
    {
        var cmd = new SqlCommand(sql, c, t);
        foreach (var (name, value) in parameters)
        {
            if (value is string text) cmd.Parameters.Add(name, name=="@name" ? SqlDbType.NVarChar : SqlDbType.VarChar, name == "@resource" ? 255 : Math.Max(1, text.Length)).Value = text;
            else cmd.Parameters.AddWithValue(name, value);
        }
        return cmd;
    }

    public static async Task<int> Execute(SqlConnection c, SqlTransaction? t, string sql, CancellationToken ct,
        params (string Name, object Value)[] parameters)
    {
        await using var cmd = Command(c,t,sql,parameters);
        return await cmd.ExecuteNonQueryAsync(ct);
    }

    public static async Task<List<T>> Query<T>(SqlConnection c, SqlTransaction? t, string sql,
        Func<SqlDataReader,T> read, CancellationToken ct, params (string Name, object Value)[] parameters)
    {
        await using var cmd = Command(c,t,sql,parameters);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        var list = new List<T>();
        while (await reader.ReadAsync(ct)) list.Add(read(reader));
        return list;
    }
}
