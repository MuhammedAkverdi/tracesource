using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace Trace.Browser.Trace;

internal enum TraceOutcome
{
    Ready,
    Slice,
    AuthRequired,
    Stopped,
    Unavailable,
    TooLarge,
    Malformed,
    NotFound
}

internal sealed record TraceQueryResult(TraceOutcome Outcome, string? Reason, JsonElement? Evidence, int MatchCount)
{
    public static TraceQueryResult Simple(TraceOutcome outcome, string? reason = null) =>
        new(outcome, reason, null, 0);
}

/// <summary>
/// Client for the V9 local TRACE server. It speaks exactly the protocol V9 already
/// exposes and adds no endpoint of its own (V10 section 5).
///
/// The token lives only in this object, only for the life of the process, and only
/// as a request header. It is never written to disk, a log, a URL or a command
/// line (V10 section 6).
/// </summary>
internal sealed class TraceServerClient : IDisposable
{
    public const string Host = "127.0.0.1";
    public const int Port = 8082;
    public const string ReadyPath = "/__trace/ready";
    public const string InteractionPath = "/__trace/pilot-interaction";

    /// <summary>BANK HOTFIX 010: runtime locators of server-rendered UI.</summary>
    public const string UiBindingsPath = "/__trace/ui-bindings";

    /// <summary>Aligned with the V9 server's own response bound.</summary>
    public const int MaxResponseBytes = 1024 * 1024;

    /// <summary>
    /// BANK V12.6: /__trace/ui-bindings also carries the static structural locator
    /// set of every analyzed view. Aligned with the server's UI_BINDINGS_MAX_TOTAL_BYTES.
    /// </summary>
    public const int MaxUiBindingsBytes = 16 * 1024 * 1024;

    private const string TokenHeader = "X-Trace-Token";

    private readonly HttpClient _http;
    private readonly Uri _baseAddress;

    /// <summary>
    /// Held as bytes so <see cref="Lock"/> can overwrite it. The transient string
    /// handed to the header cannot be zeroed; it is not retained by this class.
    /// </summary>
    private byte[]? _token;

    /// <summary>Production client: the fixed V9 loopback service.</summary>
    public TraceServerClient() : this(new Uri($"http://{Host}:{Port}"))
    {
    }

    /// <summary>
    /// Test constructor. The self-test and the offline suite point the same client
    /// code at a synthetic loopback server, so what is tested is what ships.
    /// </summary>
    public TraceServerClient(Uri baseAddress)
    {
        _baseAddress = baseAddress;
        // V10 section 12: only this loopback client bypasses the proxy. The bank
        // page keeps the machine's normal network configuration.
        var handler = new HttpClientHandler
        {
            UseProxy = false,
            Proxy = null,
            AllowAutoRedirect = false,
            UseCookies = false
        };

        _http = new HttpClient(handler)
        {
            BaseAddress = baseAddress,
            Timeout = TimeSpan.FromSeconds(60)
        };
    }

    public bool HasToken => _token is { Length: > 0 };

    public async Task<bool> RecordClickAsync(ConfidenceView view, JsonElement? evidence)
    {
        if (_token is not { Length: > 0 } token) return false;
        using var request = new HttpRequestMessage(HttpMethod.Post,"/trace-map/click-summary");
        request.Headers.TryAddWithoutValidation(TokenHeader,Encoding.ASCII.GetString(token));
        request.Content = new StringContent(JsonSerializer.Serialize(ClickSummary.Counts(view,evidence,ClickSummary.PackagedCodes())),Encoding.UTF8,"application/json");
        try {
            using var response = await _http.SendAsync(request).ConfigureAwait(false);
            return response.StatusCode == HttpStatusCode.NoContent;
        } catch (Exception e) when (e is HttpRequestException or TaskCanceledException or IOException) { return false; }
    }

    public Task<TraceQueryResult> QueryConfidenceAsync(string page, string selector, string eventName) =>
        SendAsync("/trace-map/interaction?page=" + Uri.EscapeDataString(page) +
            "&selector=" + Uri.EscapeDataString(selector) + "&event=" + Uri.EscapeDataString(eventName), default);

    /// <summary>Accepts only the 64-character token grammar V9 prints.</summary>
    public static bool IsWellFormedToken(string? token) => TraceId.IsValid(token);

    public void Unlock(string token) => _token = Encoding.ASCII.GetBytes(token);

    /// <summary>Clears the token from this process (V10 section 6).</summary>
    public void Lock()
    {
        if (_token is { } token) Array.Clear(token);
        _token = null;
    }

    /// <summary>GET /__trace/ready — the token validation step.</summary>
    public async Task<TraceQueryResult> CheckReadyAsync(CancellationToken cancellation = default)
    {
        var response = await SendAsync(ReadyPath, cancellation).ConfigureAwait(false);
        if (response.Outcome != TraceOutcome.Slice) return response;

        var ready = Js.Get(response.Evidence, "ready");
        return ready is { ValueKind: JsonValueKind.True }
            ? TraceQueryResult.Simple(TraceOutcome.Ready)
            : TraceQueryResult.Simple(TraceOutcome.Malformed, "TRACE_SERVER_NOT_READY");
    }

    /// <summary>
    /// GET /__trace/pilot-interaction?traceId=... for one exact trace id.
    /// An id that does not match the grammar is never sent (V10 section 24).
    /// </summary>
    public async Task<TraceQueryResult> QueryInteractionAsync(string traceId, CancellationToken cancellation = default)
    {
        if (!TraceId.IsValid(traceId))
        {
            return TraceQueryResult.Simple(TraceOutcome.Stopped, "INVALID_TRACE_ID");
        }

        var response = await SendAsync($"{InteractionPath}?traceId={traceId}", cancellation).ConfigureAwait(false);
        if (response.Outcome != TraceOutcome.Slice) return response;

        try
        {
            var slice = response.Evidence!.Value;
            SliceValidator.ValidateStringLengths(slice);
            var evidence = SliceValidator.Validate(slice, traceId, out var matchCount);
            return new TraceQueryResult(TraceOutcome.Slice, null, evidence, matchCount);
        }
        catch (TraceSliceException error)
        {
            return TraceQueryResult.Simple(TraceOutcome.Stopped, error.Message);
        }
    }

    /// <summary>Static retrieval only; the host must authorize the current A6 instance.</summary>
    public async Task<TraceQueryResult> QueryBackendInteractionAsync(string callsiteId, CancellationToken cancellation = default)
    {
        if (!TraceId.IsValid(callsiteId)) return TraceQueryResult.Simple(TraceOutcome.Stopped, BackendInteractionStatus.Mismatch);
        var response = await SendAsync("/__trace/backend-interaction?callsiteId=" + callsiteId, cancellation).ConfigureAwait(false);
        if (response.Outcome != TraceOutcome.Slice) return response;
        try { SliceValidator.ValidateStringLengths(response.Evidence!.Value); return response; }
        catch (TraceSliceException error) { return TraceQueryResult.Simple(TraceOutcome.Stopped, error.Message); }
    }

    /// <summary>
    /// GET /__trace/ui-bindings. A server without the endpoint (V9/V10) answers 404:
    /// that is "no runtime locators", never an error that could hide a stop.
    /// A 409 (e.g. SOURCE_CHANGED_AFTER_SNAPSHOT) is a stop and blocks arming.
    /// </summary>
    public async Task<(TraceQueryResult Result, UiBindingSet Bindings)> GetUiBindingsAsync(CancellationToken cancellation = default)
    {
        var response = await SendAsync(UiBindingsPath, cancellation, MaxUiBindingsBytes).ConfigureAwait(false);
        if (response.Outcome == TraceOutcome.NotFound) return (TraceQueryResult.Simple(TraceOutcome.Ready), UiBindingSet.Empty);
        if (response.Outcome != TraceOutcome.Slice) return (response, UiBindingSet.Empty);
        try
        {
            SliceValidator.ValidateStringLengths(response.Evidence!.Value);
            return (TraceQueryResult.Simple(TraceOutcome.Ready), UiBindingValidator.Parse(response.Evidence!.Value));
        }
        catch (TraceSliceException error)
        {
            return (TraceQueryResult.Simple(TraceOutcome.Stopped, error.Message), UiBindingSet.Empty);
        }
    }

    // One authenticated request, one fresh server snapshot/package re-proof.
    // Inner sets keep their existing snapshot/receipt validators and bounds.
    internal async Task<(TraceQueryResult Result, UiBindingSet Bindings, TemplateOriginSet Templates, AttributeOriginSet Attributes)>
        GetArmInputsAsync(CancellationToken cancellation = default)
    {
        var response = await SendAsync("/__trace/arm-inputs", cancellation,
            MaxUiBindingsBytes + MaxTemplateOriginsBytes + MaxAttributeOriginsBytes + 512).ConfigureAwait(false);
        if (response.Outcome == TraceOutcome.NotFound) {
            var (result, bindings) = await GetUiBindingsAsync(cancellation).ConfigureAwait(false);
            var templates = result.Outcome == TraceOutcome.Ready
                ? await GetTemplateOriginsAsync(bindings.SnapshotSha256, cancellation).ConfigureAwait(false)
                : TemplateOriginSet.Unavailable("ARM_INPUTS_UNAVAILABLE");
            var attributes = await GetAttributeOriginsAsync(templates, cancellation).ConfigureAwait(false);
            return (result, bindings, templates, attributes);
        }
        if (response.Outcome == TraceOutcome.Slice) {
            try {
                var envelope = response.Evidence!.Value;
                if (envelope.GetProperty("schemaVersion").GetString() != "trace.pilot.arm-inputs/1")
                    throw new TraceSliceException("PILOT_ARM_INPUTS_SCHEMA");
                var ui = envelope.GetProperty("bindings");
                var origins = envelope.GetProperty("templates");
                var definitions = envelope.GetProperty("attributes");
                if (Encoding.UTF8.GetByteCount(ui.GetRawText()) > MaxUiBindingsBytes ||
                    Encoding.UTF8.GetByteCount(origins.GetRawText()) > MaxTemplateOriginsBytes ||
                    Encoding.UTF8.GetByteCount(definitions.GetRawText()) > MaxAttributeOriginsBytes)
                    throw new TraceSliceException("PILOT_ARM_INPUTS_TOO_LARGE");
                SliceValidator.ValidateStringLengths(ui);
                var bindings = UiBindingValidator.Parse(ui);
                var templates = TemplateOriginSet.Parse(origins, bindings.SnapshotSha256);
                var attributes = templates.IsReady ? AttributeOriginSet.Parse(definitions, templates)
                    : AttributeOriginSet.Unavailable("ATTRIBUTE_ORIGINS_TEMPLATE_SET_UNAVAILABLE");
                return (TraceQueryResult.Simple(TraceOutcome.Ready), bindings, templates, attributes);
            } catch (Exception error) when (error is TraceSliceException or KeyNotFoundException or InvalidOperationException or JsonException) {
                response = TraceQueryResult.Simple(TraceOutcome.Stopped, "PILOT_ARM_INPUTS_REJECTED");
            }
        }
        return (response, UiBindingSet.Empty, TemplateOriginSet.Unavailable("ARM_INPUTS_UNAVAILABLE"),
            AttributeOriginSet.Unavailable("ARM_INPUTS_UNAVAILABLE"));
    }

    /// <summary>V12.7-A3: template origin candidates of the analyzed snapshot.</summary>
    public const string TemplateOriginsPath = "/__trace/template-origins";

    /// <summary>Aligned with the server's TEMPLATE_ORIGINS_MAX_BYTES.</summary>
    public const int MaxTemplateOriginsBytes = 64 * 1024 * 1024;

    /// <summary>
    /// V12.7-A3: GET /__trace/template-origins. Never blocks arming: an absent,
    /// refused, oversized or malformed set only leaves every template binding
    /// UNVERIFIED / UNVERIFIED_SOURCE_SPAN_UNAVAILABLE, with the exact reason.
    /// </summary>
    public async Task<TemplateOriginSet> GetTemplateOriginsAsync(string? expectedSnapshotSha256, CancellationToken cancellation = default)
    {
        var response = await SendAsync(TemplateOriginsPath, cancellation, MaxTemplateOriginsBytes).ConfigureAwait(false);
        if (response.Outcome != TraceOutcome.Slice) return TemplateOriginSet.Unavailable("TEMPLATE_ORIGINS_" + response.Outcome.ToString().ToUpperInvariant());
        return TemplateOriginSet.Parse(response.Evidence!.Value, expectedSnapshotSha256);
    }

    public async Task<TemplateOriginSet> GetUiSourceVerifierAsync(string? snapshot, CancellationToken cancellation = default)
    {
        var response = await SendAsync("/__trace/ui-source-verifier", cancellation, MaxTemplateOriginsBytes).ConfigureAwait(false);
        return response.Outcome == TraceOutcome.Slice ? TemplateOriginSet.Parse(response.Evidence!.Value, snapshot)
            : TemplateOriginSet.Unavailable(response.Reason ?? "UI_SOURCE_VERIFIER_UNAVAILABLE");
    }

    /// <summary>V12.7-A4: attribute definitions of every template candidate.</summary>
    public const string AttributeOriginsPath = "/__trace/attribute-origins";

    /// <summary>Aligned with the server's ATTRIBUTE_ORIGINS_MAX_BYTES.</summary>
    public const int MaxAttributeOriginsBytes = 64 * 1024 * 1024;

    /// <summary>
    /// V12.7-A4: GET /__trace/attribute-origins, validated against the A3 set it must
    /// describe. Never blocks arming: an absent, refused or malformed set only leaves
    /// every attribute UNVERIFIED / UNVERIFIED_SOURCE_SPAN_UNAVAILABLE.
    /// </summary>
    public async Task<AttributeOriginSet> GetAttributeOriginsAsync(TemplateOriginSet templates, CancellationToken cancellation = default)
    {
        if (!templates.IsReady) return AttributeOriginSet.Unavailable("ATTRIBUTE_ORIGINS_TEMPLATE_SET_UNAVAILABLE");
        var response = await SendAsync(AttributeOriginsPath, cancellation, MaxAttributeOriginsBytes).ConfigureAwait(false);
        if (response.Outcome != TraceOutcome.Slice) return AttributeOriginSet.Unavailable("ATTRIBUTE_ORIGINS_" + response.Outcome.ToString().ToUpperInvariant());
        return AttributeOriginSet.Parse(response.Evidence!.Value, templates);
    }

    /// <summary>V12.7-A5: DOM-operation callsites of the analyzed snapshot's scripts.</summary>
    public const string DynamicDomOriginsPath = "/__trace/dynamic-dom-origins";

    /// <summary>Aligned with the server's DYNAMIC_DOM_ORIGINS_MAX_BYTES.</summary>
    public const int MaxDynamicDomOriginsBytes = 64 * 1024 * 1024;

    /// <summary>
    /// V12.7-A5: GET /__trace/dynamic-dom-origins, bound to the expected snapshot.
    /// Never blocks arming: an absent, refused or malformed set only leaves every
    /// dynamic DOM provenance UNVERIFIED / UNVERIFIED_DYNAMIC_DOM_RECEIPT.
    /// </summary>
    public async Task<DynamicDomOriginSet> GetDynamicDomOriginsAsync(string? expectedSnapshotSha256, CancellationToken cancellation = default)
    {
        var response = await SendAsync(DynamicDomOriginsPath, cancellation, MaxDynamicDomOriginsBytes).ConfigureAwait(false);
        if (response.Outcome != TraceOutcome.Slice) return DynamicDomOriginSet.Unavailable("DYNAMIC_DOM_ORIGINS_" + response.Outcome.ToString().ToUpperInvariant());
        return DynamicDomOriginSet.Parse(response.Evidence!.Value, expectedSnapshotSha256);
    }

    public const string NetworkCausalityPath = "/__trace/network-causality";
    public const int MaxNetworkCausalityBytes = 64 * 1024 * 1024;

    public async Task<NetworkCausalitySet> GetNetworkCausalityAsync(string? expectedSnapshotSha256, CancellationToken cancellation = default)
    {
        var response = await SendAsync(NetworkCausalityPath, cancellation, MaxNetworkCausalityBytes).ConfigureAwait(false);
        if (response.Outcome != TraceOutcome.Slice) return NetworkCausalitySet.Unavailable("NETWORK_CAUSALITY_" + response.Outcome.ToString().ToUpperInvariant());
        return NetworkCausalitySet.Parse(response.Evidence!.Value, expectedSnapshotSha256);
    }

    /// <summary>V12.7-A8: the served-source contract of the pinned snapshot's JavaScript.</summary>
    public const string LiveSourceAuthorityPath = "/__trace/live-source-authority";

    /// <summary>
    /// V12.7-A8: GET /__trace/live-source-authority after an interaction. The server
    /// re-proves the pinned snapshot for this request; its refusal (e.g.
    /// SOURCE_CHANGED_AFTER_SNAPSHOT) is kept as a TRACE_STOPPED set, never a stale set.
    /// </summary>
    public async Task<LiveSourceAuthoritySet> GetLiveSourceAuthorityAsync(string? expectedSnapshotSha256, CancellationToken cancellation = default)
    {
        var response = await SendAsync(LiveSourceAuthorityPath, cancellation, LiveSourceAuthoritySet.MaxBytes).ConfigureAwait(false);
        if (response.Outcome == TraceOutcome.Stopped) return LiveSourceAuthoritySet.Stopped(response.Reason);
        if (response.Outcome != TraceOutcome.Slice) return LiveSourceAuthoritySet.Unavailable("LIVE_SOURCE_AUTHORITY_" + response.Outcome.ToString().ToUpperInvariant());
        return LiveSourceAuthoritySet.Parse(response.Evidence!.Value, expectedSnapshotSha256);
    }

    public async Task<ParseInertPolicy?> GetParseInertPolicyAsync(string? snapshot, CancellationToken cancellation = default)
    {
        var response = await SendAsync(ParseInertPolicy.Path, cancellation, ParseInertPolicy.MaxBytes + 1024).ConfigureAwait(false);
        return response.Outcome == TraceOutcome.Slice ? ParseInertPolicy.Parse(response.Evidence!.Value, snapshot) : null;
    }

    internal async Task<RuntimeWitnessBrowserLaunch?> GetRuntimeWitnessBrowserLaunchAsync()
    {
        if (_token is not { Length: > 0 } token || _baseAddress.Scheme != "http" || !_baseAddress.IsLoopback) return null;
        System.Net.Sockets.Socket? socket = null;
        try {
            using var handler = new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false, UseCookies = false,
                ConnectCallback = async (context, cancellation) => {
                    socket = new System.Net.Sockets.Socket(System.Net.Sockets.AddressFamily.InterNetwork,
                        System.Net.Sockets.SocketType.Stream, System.Net.Sockets.ProtocolType.Tcp);
                    try { await socket.ConnectAsync(context.DnsEndPoint, cancellation); return new System.Net.Sockets.NetworkStream(socket, ownsSocket: true); }
                    catch { socket.Dispose(); throw; }
                }};
            using var client = new HttpClient(handler) { BaseAddress = _baseAddress, Timeout = TimeSpan.FromSeconds(5) };
            using var request = new HttpRequestMessage(HttpMethod.Get, "/runtime-witness/browser-launch");
            request.Headers.TryAddWithoutValidation(TokenHeader, Encoding.ASCII.GetString(token));
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode || response.Content.Headers.ContentLength is > 8192) return null;
            using var json = JsonDocument.Parse(await ReadBoundedAsync(response, 8192, default).ConfigureAwait(false));
            var root = json.RootElement;
            if (!root.TryGetProperty("launch", out var value) || value.ValueKind != JsonValueKind.Object ||
                value.GetProperty("role").GetString() != "WEB" || value.GetProperty("browserBootstrap").ValueKind != JsonValueKind.True ||
                value.GetProperty("entryMvid").GetString() != value.GetProperty("bootstrapMvid").GetString()) return null;
            var launch = new RuntimeWitnessBrowserLaunch(Guid.Parse(value.GetProperty("session").GetString()!), Guid.Parse(value.GetProperty("process").GetString()!),
                value.GetProperty("pid").GetInt32(), value.GetProperty("ticks").GetString()!,
                value.GetProperty("receiverPid").GetInt32(), value.GetProperty("receiverTicks").GetString()!,
                value.GetProperty("receiverPath").GetString()!, value.GetProperty("receiverHash").GetString()!,
                value.GetProperty("hostPid").GetInt32(), value.GetProperty("hostTicks").GetString()!,
                value.GetProperty("s2Path").GetString()!, value.GetProperty("s2Hash").GetString()!,
                value.GetProperty("bootstrapPath").GetString()!, value.GetProperty("bootstrapHash").GetString()!);
            // Bind this exact authenticated HTTP response to the Receiver's
            // actual parent process, not an unrelated service on the same port.
            var peer = socket == null ? null : global::Trace.ReceivingRequestSpike.TcpProcessOwnership.Read(socket);
            if (peer == null || peer.Value.ClientPid != launch.HostPid ||
                peer.Value.ClientTicks.ToString(System.Globalization.CultureInfo.InvariantCulture) != launch.HostTicks ||
                global::Trace.ReceivingRequestSpike.TcpProcessOwnership.Read(socket!) != peer ||
                !ReferenceEquals(_token, token)) return null;
            return launch;
        } catch (Exception e) when (e is JsonException or KeyNotFoundException or FormatException or InvalidOperationException or
            HttpRequestException or IOException or TaskCanceledException or System.Net.Sockets.SocketException or TraceSliceException) { return null; }
        finally { socket?.Dispose(); }
    }

    private async Task<TraceQueryResult> SendAsync(string path, CancellationToken cancellation, int maxBytes = MaxResponseBytes)
    {
        if (_token is not { Length: > 0 } token)
        {
            return TraceQueryResult.Simple(TraceOutcome.AuthRequired, "AUTH_REQUIRED");
        }

        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.TryAddWithoutValidation(TokenHeader, Encoding.ASCII.GetString(token));

        HttpResponseMessage response;
        try
        {
            response = await _http
                .SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellation)
                .ConfigureAwait(false);
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException or IOException)
        {
            // The exception text can carry environment detail; only a fixed code leaves here.
            return TraceQueryResult.Simple(TraceOutcome.Unavailable, "TRACE_SERVER_UNAVAILABLE");
        }

        using (response)
        {
            if (response.StatusCode == HttpStatusCode.Unauthorized)
            {
                return TraceQueryResult.Simple(TraceOutcome.AuthRequired, "AUTH_REQUIRED");
            }

            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                return TraceQueryResult.Simple(TraceOutcome.NotFound, "TRACE_ENDPOINT_NOT_FOUND");
            }

            // A declared length over the bound is refused before the body is read.
            if (response.Content.Headers.ContentLength is { } declared && declared > maxBytes)
            {
                return TraceQueryResult.Simple(TraceOutcome.TooLarge, "PILOT_INTERACTION_RESPONSE_TOO_LARGE");
            }

            string body;
            try
            {
                body = await ReadBoundedAsync(response, maxBytes, cancellation).ConfigureAwait(false);
            }
            catch (TraceSliceException)
            {
                return TraceQueryResult.Simple(TraceOutcome.TooLarge, "PILOT_INTERACTION_RESPONSE_TOO_LARGE");
            }
            catch (Exception error) when (error is HttpRequestException or TaskCanceledException or IOException)
            {
                return TraceQueryResult.Simple(TraceOutcome.Unavailable, "TRACE_SERVER_UNAVAILABLE");
            }

            JsonElement parsed;
            try
            {
                parsed = JsonDocument.Parse(body).RootElement.Clone();
            }
            catch (JsonException)
            {
                return TraceQueryResult.Simple(TraceOutcome.Malformed, "MALFORMED_PILOT_INTERACTION");
            }

            if (!response.IsSuccessStatusCode)
            {
                // V9 answers a refusal as { state: TRACE_STOPPED, reason: <code> }.
                var reason = Js.AsString(Js.Get(parsed, "reason"));
                return TraceQueryResult.Simple(TraceOutcome.Stopped, reason ?? "TRACE_SERVER_REFUSED");
            }

            return new TraceQueryResult(TraceOutcome.Slice, null, parsed, 0);
        }
    }

    /// <summary>Reads at most the bound, so an oversized body is never buffered whole.</summary>
    private static async Task<string> ReadBoundedAsync(HttpResponseMessage response, int maxBytes, CancellationToken cancellation)
    {
        await using var stream = await response.Content.ReadAsStreamAsync(cancellation).ConfigureAwait(false);
        using var buffer = new MemoryStream();
        var chunk = new byte[16 * 1024];

        while (true)
        {
            var read = await stream.ReadAsync(chunk, cancellation).ConfigureAwait(false);
            if (read == 0) break;

            if (buffer.Length + read > maxBytes)
            {
                throw new TraceSliceException("PILOT_INTERACTION_RESPONSE_TOO_LARGE");
            }

            buffer.Write(chunk, 0, read);
        }

        return Encoding.UTF8.GetString(buffer.GetBuffer(), 0, (int)buffer.Length);
    }

    public void Dispose()
    {
        Lock();
        _http.Dispose();
    }
}
