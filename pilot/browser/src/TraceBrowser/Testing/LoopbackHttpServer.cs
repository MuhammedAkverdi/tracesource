using System.Net;
using System.Net.Sockets;
using System.Text;

namespace Trace.Browser.Testing;

internal sealed record LoopbackRequest(string Method, string Target, IReadOnlyDictionary<string, string> Headers);

/// <param name="Location">V12.7-A7: a redirect target (test fixture only).</param>
/// <param name="CacheControl">V12.7-A7: a cacheable fixture answer; every other answer stays no-store.</param>
/// <param name="Drop">V12.7-A7: close the connection without any answer (a failed load).</param>
/// <param name="Bytes">V12.7-A8: exact body bytes (BOM, CRLF, legacy charset or compressed fixtures); overrides <paramref name="Body"/>.</param>
/// <param name="ContentEncoding">V12.7-A8: a Content-Encoding header for a pre-compressed <paramref name="Bytes"/> body.</param>
internal sealed record LoopbackResponse(int Status, string Body, string ContentType = "application/json; charset=utf-8", string? ContentSecurityPolicy = null,
    string? Location = null, string CacheControl = "no-store", bool Drop = false, byte[]? Bytes = null, string? ContentEncoding = null)
{
    public static LoopbackResponse Json(int status, string body) => new(status, body);
    public static LoopbackResponse Html(string body) => new(200, body, "text/html; charset=utf-8");
    public static LoopbackResponse NotFound() => new(404, "not found", "text/plain; charset=utf-8");
}

/// <summary>
/// A loopback HTTP server for the browser's own tests.
///
/// Deliberately built on TcpListener rather than HttpListener: HttpListener needs a
/// URL reservation, which needs administrator rights, and V10 section 4 rules that
/// out. It binds 127.0.0.1 on an ephemeral port, serves only synthetic content, and
/// reaches no network.
/// </summary>
internal sealed class LoopbackHttpServer : IDisposable
{
    private readonly TcpListener _listener;
    private readonly Func<LoopbackRequest, LoopbackResponse> _handler;
    private readonly CancellationTokenSource _cancellation = new();

    public LoopbackHttpServer(Func<LoopbackRequest, LoopbackResponse> handler)
    {
        _handler = handler;
        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start();
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _ = Task.Run(AcceptLoopAsync);
    }

    public int Port { get; }

    public string Origin => $"http://127.0.0.1:{Port}";

    /// <summary>Every request the server saw, for asserting what did and did not leave the browser.</summary>
    public List<LoopbackRequest> Requests { get; } = [];

    private async Task AcceptLoopAsync()
    {
        while (!_cancellation.IsCancellationRequested)
        {
            TcpClient client;
            try
            {
                client = await _listener.AcceptTcpClientAsync(_cancellation.Token).ConfigureAwait(false);
            }
            catch (Exception error) when (error is OperationCanceledException or ObjectDisposedException or SocketException)
            {
                return;
            }

            _ = Task.Run(() => ServeAsync(client));
        }
    }

    private async Task ServeAsync(TcpClient client)
    {
        using (client)
        {
            try
            {
                await using var stream = client.GetStream();
                var request = await ReadRequestAsync(stream).ConfigureAwait(false);
                if (request is null) return;

                lock (Requests) Requests.Add(request);

                var response = _handler(request);
                if (response.Drop) return;
                var body = response.Bytes ?? Encoding.UTF8.GetBytes(response.Body);
                var header = Encoding.ASCII.GetBytes(
                    $"HTTP/1.1 {response.Status} {Reason(response.Status)}\r\n" +
                    $"Content-Type: {response.ContentType}\r\n" +
                    $"Content-Length: {body.Length}\r\n" +
                    (response.ContentEncoding is { } encoding ? $"Content-Encoding: {encoding}\r\n" : string.Empty) +
                    (response.ContentSecurityPolicy is { } csp ? $"Content-Security-Policy: {csp}\r\n" : string.Empty) +
                    (response.Location is { } location ? $"Location: {location}\r\n" : string.Empty) +
                    $"Cache-Control: {response.CacheControl}\r\n" +
                    "Connection: close\r\n\r\n");

                await stream.WriteAsync(header).ConfigureAwait(false);
                await stream.WriteAsync(body).ConfigureAwait(false);
                await stream.FlushAsync().ConfigureAwait(false);
            }
            catch (Exception error) when (error is IOException or SocketException or ObjectDisposedException)
            {
                // The peer went away mid-exchange; nothing to report in a test server.
            }
        }
    }

    private static async Task<LoopbackRequest?> ReadRequestAsync(NetworkStream stream)
    {
        var buffer = new byte[16 * 1024];
        var read = 0;

        // Headers only; these tests never send a request body.
        while (read < buffer.Length)
        {
            var count = await stream.ReadAsync(buffer.AsMemory(read)).ConfigureAwait(false);
            if (count == 0) break;
            read += count;
            if (Encoding.ASCII.GetString(buffer, 0, read).Contains("\r\n\r\n", StringComparison.Ordinal)) break;
        }

        var text = Encoding.ASCII.GetString(buffer, 0, read);
        var lines = text.Split("\r\n");
        var start = lines.FirstOrDefault()?.Split(' ');
        if (start is not { Length: >= 2 }) return null;

        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in lines.Skip(1))
        {
            if (string.IsNullOrEmpty(line)) break;
            var separator = line.IndexOf(':');
            if (separator <= 0) continue;
            headers[line[..separator].Trim()] = line[(separator + 1)..].Trim();
        }

        return new LoopbackRequest(start[0], start[1], headers);
    }

    private static string Reason(int status) => status switch
    {
        200 => "OK",
        302 => "Found",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        _ => "Status"
    };

    public void Dispose()
    {
        _cancellation.Cancel();
        try
        {
            _listener.Stop();
        }
        catch (SocketException)
        {
            // Already stopped.
        }
        _cancellation.Dispose();
    }
}
