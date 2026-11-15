using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

/// <summary>Direct, unmodified UTF-8 HTML only. Response bytes remain transient and are never logged.</summary>
internal sealed class UiSourceDocumentAuthority : IUiSourceAuthorityProvider
{
    private sealed class Document(string request, string frame, string loader, string path, string uriDigest)
    {
        public string Request { get; } = request;
        public string Frame { get; } = frame;
        public string Loader { get; } = loader;
        public string Path { get; } = path;
        public string UriDigest { get; } = uriDigest;
        public bool Eligible { get; set; }
        public string? Hash { get; set; }
        public string? NativeHash { get; set; }
        public int NativeResponses { get; set; }
    }
    private CoreWebView2? _core;
    private readonly Dictionary<string, Document> _requests = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Document> _frames = new(StringComparer.Ordinal);
    private readonly Dictionary<string, int> _uriUses = new(StringComparer.Ordinal);
    private bool _failed;
    internal event Action<CoreWebView2WebResourceResponseReceivedEventArgs, ReadOnlyMemory<byte>>? NativeBodyMeasured;
    public async Task AttachAsync(CoreWebView2 core)
    {
        if (_core is not null) return;
        _core = core;
        core.NavigationStarting += (_, _) => { _frames.Clear(); _requests.Clear(); _uriUses.Clear(); };
        core.WebResourceResponseReceived += Received;
        core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent").DevToolsProtocolEventReceived += (_, args) => Request(args.ParameterObjectAsJson);
        core.GetDevToolsProtocolEventReceiver("Network.responseReceived").DevToolsProtocolEventReceived += (_, args) => Response(args.ParameterObjectAsJson);
        core.GetDevToolsProtocolEventReceiver("Network.loadingFinished").DevToolsProtocolEventReceived += (_, args) => Finished(args.ParameterObjectAsJson);
        try { await core.CallDevToolsProtocolMethodAsync("Network.enable", "{\"maxResourceBufferSize\":4194304,\"maxTotalBufferSize\":16777216}"); }
        catch (Exception ex) when (ex is System.Runtime.InteropServices.COMException or InvalidOperationException or ObjectDisposedException) { _failed = true; }
    }
    private void Request(string json)
    {
        try
        {
            using var parsed = JsonDocument.Parse(json);
            var r = parsed.RootElement;
            var url = r.GetProperty("request").GetProperty("url").GetString()!;
            var uriDigest = Digest(url);
            if (_uriUses.Count >= 2048) { _failed = true; return; }
            _uriUses[uriDigest] = _uriUses.GetValueOrDefault(uriDigest) + 1;
            if (!r.TryGetProperty("type", out var type) || type.GetString() != "Document") return;
            if (_requests.Count >= 128) { _failed = true; return; }
            if (r.GetProperty("request").GetProperty("method").GetString() != "GET") return;
            var path = LiveSourceVerifier.ExactPath(url);
            if (path is null) return;
            var d = new Document(r.GetProperty("requestId").GetString()!, r.GetProperty("frameId").GetString()!, r.GetProperty("loaderId").GetString()!, path, uriDigest);
            _requests[d.Request] = d;
            _frames[d.Frame] = d;
        }
        catch (Exception ex) when (ex is JsonException or KeyNotFoundException or InvalidOperationException or ArgumentException) { _failed = true; }
    }
    private void Response(string json)
    {
        try
        {
            using var parsed = JsonDocument.Parse(json);
            var r = parsed.RootElement;
            if (!_requests.TryGetValue(r.GetProperty("requestId").GetString()!, out var d)) return;
            var response = r.GetProperty("response");
            var headers = response.GetProperty("headers").EnumerateObject()
                .Where(p => p.Name.Equals("content-type", StringComparison.OrdinalIgnoreCase)).ToArray();
            d.Eligible = r.GetProperty("frameId").GetString() == d.Frame && r.GetProperty("loaderId").GetString() == d.Loader &&
                Digest(response.GetProperty("url").GetString()!) == d.UriDigest &&
                response.GetProperty("status").GetInt32() == 200 && response.GetProperty("mimeType").GetString() == "text/html" &&
                !(response.TryGetProperty("fromServiceWorker", out var sw) && sw.GetBoolean()) &&
                !(response.TryGetProperty("fromDiskCache", out var cache) && cache.GetBoolean()) &&
                headers.Length == 1 && string.Equals(headers[0].Value.GetString()?.Replace(" ", "", StringComparison.Ordinal), "text/html;charset=utf-8", StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception ex) when (ex is JsonException or KeyNotFoundException or InvalidOperationException or ArgumentException) { _failed = true; }
    }
    // The immutable WebView2 response stream supplies bytes even when CDP exposes
    // decoded text. Correlate only one request/response for the exact full URI;
    // a second frame/fetch/retry at that URI invalidates this narrow receipt.
    private async void Received(object? sender, CoreWebView2WebResourceResponseReceivedEventArgs args)
    {
        try
        {
            var digest = Digest(args.Request.Uri);
            var candidates = _requests.Values.Where(d => d.UriDigest == digest).ToArray();
            if (candidates.Length != 1) return;
            var d = candidates[0];
            if (++d.NativeResponses != 1 || _uriUses.GetValueOrDefault(digest) != 1 || args.Request.Method != "GET" || args.Response.StatusCode != 200) return;
            if (!string.Equals(args.Response.Headers.GetHeader("content-type")?.Replace(" ", "", StringComparison.Ordinal),
                "text/html;charset=utf-8", StringComparison.OrdinalIgnoreCase)) return;
            // Refuse compression here: no assumption about raw vs decoded stream bytes.
            if (args.Response.Headers.Contains("content-encoding") &&
                !string.Equals(args.Response.Headers.GetHeader("content-encoding"), "identity", StringComparison.OrdinalIgnoreCase)) return;
            using var stream = await args.Response.GetContentAsync();
            if (stream is null) return;
            using var bytes = new MemoryStream();
            var buffer = new byte[16384];
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            int count;
            while ((count = await stream.ReadAsync(buffer, timeout.Token)) != 0)
            {
                if (bytes.Length + count > 4 * 1024 * 1024) return;
                bytes.Write(buffer, 0, count);
            }
            var measured = bytes.ToArray();
            try {
                var hash = ParserInputHash(measured);
                if (_requests.TryGetValue(d.Request, out var current) && ReferenceEquals(current, d)) {
                    d.NativeHash = hash;
                    NativeBodyMeasured?.Invoke(args, measured);
                }
            } finally { Array.Clear(measured); Array.Clear(buffer); if (bytes.TryGetBuffer(out var memory)) memory.AsSpan().Clear(); }
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or IOException or
            System.Runtime.InteropServices.COMException or ObjectDisposedException or OperationCanceledException) { }
    }
    private static string Digest(string value) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    internal static string? ParserInputHash(byte[] bytes)
    {
        if (bytes.Length > 4 * 1024 * 1024 || bytes.AsSpan().StartsWith(new byte[] { 0xef, 0xbb, 0xbf })) return null;
        try
        {
            var text = new UTF8Encoding(false, true).GetString(bytes);
            if (text.Contains("charset", StringComparison.OrdinalIgnoreCase) || text.Contains("encoding=", StringComparison.OrdinalIgnoreCase)) return null;
            return Convert.ToHexStringLower(SHA256.HashData(bytes));
        }
        catch (DecoderFallbackException) { return null; }
    }
    private async void Finished(string json)
    {
        try
        {
            using var parsed = JsonDocument.Parse(json);
            var request = parsed.RootElement.GetProperty("requestId").GetString()!;
            if (!_requests.TryGetValue(request, out var d) || !d.Eligible || _core is null) return;
            var raw = await _core.CallDevToolsProtocolMethodAsync("Network.getResponseBody", JsonSerializer.Serialize(new { requestId = request }));
            using var body = JsonDocument.Parse(raw);
            // CDP decoded text cannot prove exact original byte/encoding identity. Only binary CDP output qualifies.
            // A UTF-8 string may have been decoded with replacements or BOM/meta normalization.
            if (!body.RootElement.GetProperty("base64Encoded").GetBoolean()) return;
            var bytes = Convert.FromBase64String(body.RootElement.GetProperty("body").GetString()!);
            d.Hash = ParserInputHash(bytes);
        }
        catch (Exception ex) when (ex is JsonException or KeyNotFoundException or InvalidOperationException or ArgumentException or
            FormatException or System.Runtime.InteropServices.COMException or ObjectDisposedException) { }
    }
    public async Task<UiSourceAuthorityReceipt?> VerifyAsync(UiSourceVerificationContext context)
    {
        var source = context.Origin.Primary;
        var window = context.Window;
        if (_failed || _core is null || source?.TemplateKind != "HTML" || window?.Failure is not null ||
            window?.MainFrameId is null || window.LoaderId is null || window.Generation is null || !ReferenceEquals(window.Core, _core) || !_frames.TryGetValue(window.MainFrameId, out var d) ||
            d.Loader != window.LoaderId || !d.Eligible || _uriUses.GetValueOrDefault(d.UriDigest) != 1) return null;
        var measuredHash = d.Hash ?? (d.NativeResponses == 1 ? d.NativeHash : null);
        if (measuredHash is null || (d.Hash is not null && d.NativeHash is not null && d.Hash != d.NativeHash)) return null;
        var matches = context.Recomputed.Files.Where(file => ServedPath(file.Path) == d.Path).ToArray();
        if (matches.Length != 1 || matches[0].Kind != "HTML" || matches[0].RepositoryId != source.RepositoryId ||
            matches[0].Path != source.SourcePath || matches[0].SourceSha256 != measuredHash) return null;
        var frame = await _core.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}");
        using var tree = JsonDocument.Parse(frame);
        var current = tree.RootElement.GetProperty("frameTree").GetProperty("frame");
        if (current.GetProperty("id").GetString() != d.Frame || current.GetProperty("loaderId").GetString() != d.Loader) return null;
        return UiSourceAuthorityReceipt.DirectHtml(context, measuredHash, d.Loader,
            () => !_failed && _uriUses.GetValueOrDefault(d.UriDigest) == 1 &&
                _frames.TryGetValue(d.Frame, out var live) && ReferenceEquals(live, d) &&
                (d.NativeResponses <= 1) && (d.Hash is null || d.Hash == measuredHash) && (d.NativeHash is null || d.NativeHash == measuredHash));
    }
    internal static string? ServedPath(string path)
    {
        var parts = path.Split('/');
        var root = Array.FindIndex(parts, p => p.Equals("wwwroot", StringComparison.OrdinalIgnoreCase));
        if (root < 0) return null;
        var served = "/" + string.Join('/', parts[(root + 1)..]);
        return served.Contains('%') || served.Contains('\\') || served.Contains("..", StringComparison.Ordinal) ? null : served;
    }
}
