using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Trace.Browser.Trace;

// A browser capture context is a candidate, NOT an OS process certificate or a
// root/request binding. Frame/loader IDs originate at Page.getFrameTree in the host.
internal sealed record RuntimeWitnessBrowserContext(Guid Session, Guid BrowserTarget,
    Guid Document, long Generation, Guid WebProcessCandidate, string Frame, string Loader)
{
    // Opaque host registration of the actual native frame in this context.
    internal Guid FrameInstance { get; } = Guid.NewGuid();
}

// Opaque handle issued before continuing one actual paused request. No page or
// wire API accepts/reconstructs these handles. All identities stay in host memory.
internal sealed class RuntimeWitnessTransportHandle
{
    internal RuntimeWitnessTransportHandle(RuntimeWitnessBrowserContext context)
    {
        Context = context;
        RequestInstance = Guid.NewGuid();
        TraceId = Fresh(16);
        ClientSpanId = Fresh(8);
    }
    internal RuntimeWitnessBrowserContext Context { get; }
    internal Guid RequestInstance { get; }
    internal string TraceId { get; }
    internal string ClientSpanId { get; }
    internal string TraceParent => $"00-{TraceId}-{ClientSpanId}-01";
    public override string ToString() => "RuntimeWitnessTransportHandle(host-only)";
    private static string Fresh(int size)
    {
        string result;
        do { result = Convert.ToHexString(RandomNumberGenerator.GetBytes(size)).ToLowerInvariant(); }
        while (result.All(c => c == '0'));
        return result;
    }
}

internal sealed record RuntimeWitnessTransportResult(string State, string Code);

/// <summary>
/// Browser half of S2 per-request transport collection. Fetch.networkId alone
/// is insufficient: an independently received Network initiation with the exact
/// frame, loader, method and ephemeral request key must be independently received.
/// The native channels may join in either order within 250ms; root/seal is never
/// awaited. Unsupported or expired joins continue without modifying headers.
/// CAPTURE_COMPLETE is browser lifetime + header metadata only. It is never a CONFIRMED claim,
/// causal-operation proof, OS destination pin, server parser or method witness.
/// </summary>
internal sealed class RuntimeWitnessRequestTransport
{
    private sealed class Entry(string key, long started)
    {
        internal readonly string Key = key;
        internal readonly long Started = started;
        internal string? Loader, Type, Method, PauseId;
        internal Entry? Parent;
        internal long? RedirectConnection;
        internal RuntimeWitnessTransportHandle? Handle;
        internal bool Paused, Continued, HeaderMetadataMatched, Response, Finished, HeaderReportBeforePause;
        internal string? Failure;
    }
    private sealed class Arrival
    {
        internal readonly TaskCompletionSource<bool> Ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal bool Rejected;
    }
    private readonly object _gate = new();
    private readonly RuntimeWitnessBrowserContext _context;
    private readonly Uri _origin;
    private readonly int _capacity;
    private readonly long _leaseMs;
    private readonly Func<long> _now;
    private readonly byte[] _key = RandomNumberGenerator.GetBytes(32);
    private readonly Dictionary<string, Entry> _requests = new(StringComparer.Ordinal);
    private readonly Dictionary<RuntimeWitnessTransportHandle, Entry> _handles = [];
    // Bounded native-channel join only; never wait for root/seal. Failed joins are
    // tombstones until Close so late events cannot resurrect a previously sent pause.
    private readonly Dictionary<string, Arrival> _earlyPauses = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Arrival> _redirectPauses = new(StringComparer.Ordinal);
    private bool _closed;
    private bool _admissionsStopped;

    internal RuntimeWitnessBrowserContext Context => _context;
    // Host adapter only; invoked after native pause/Network joining, before the
    // continue command. Never await a seal or expose this callback to the page.
    internal Action<string, RuntimeWitnessTransportHandle>? BeforeContinue { get; set; }

    internal RuntimeWitnessRequestTransport(RuntimeWitnessBrowserContext context, Uri origin,
        int capacity = 256, long leaseMs = 10000, Func<long>? monotonicMs = null)
    {
        if (context.Session == Guid.Empty || context.BrowserTarget == Guid.Empty || context.Document == Guid.Empty ||
            context.WebProcessCandidate == Guid.Empty || context.Generation <= 0 || !Id(context.Frame) || !Id(context.Loader) ||
            !origin.IsAbsoluteUri || origin.Scheme != "http" || origin.Host is not ("127.0.0.1" or "[::1]") ||
            origin.UserInfo.Length != 0 || origin.AbsolutePath != "/" || origin.Query.Length != 0 || origin.Fragment.Length != 0 ||
            capacity is < 1 or > 4096 || leaseMs is < 1 or > 60000)
            throw new ArgumentException("RW_S2_BROWSER_CONTEXT_INVALID");
        _context = context; _origin = origin; _capacity = capacity; _leaseMs = leaseMs;
        _now = monotonicMs ?? (() => Environment.TickCount64);
    }

    // Only the host's native protocol receiver calls this. No message/body is retained.
    internal void Observe(string method, string json)
    {
        if (method is not ("Network.requestWillBeSent" or "Network.requestWillBeSentExtraInfo" or
            "Network.responseReceived" or "Network.loadingFinished" or "Network.loadingFailed" or "Network.requestServedFromCache" or
            "Page.frameNavigated" or "Page.navigatedWithinDocument" or "Page.frameDetached")) return;
        lock (_gate)
        {
            if (_closed) return;
            Entry? affected = null;
            try
            {
                using var document = Parse(json);
                var root = document.RootElement;
                if (method is "Page.frameNavigated" or "Page.navigatedWithinDocument" or "Page.frameDetached")
                {
                    var frame = method == "Page.frameNavigated" ? Text(root.GetProperty("frame"), "id") : Text(root, "frameId");
                    if (frame == _context.Frame) {
                        var documents = _requests.Values.Where(e => e.Type == "Document" && e.Handle != null && e.Failure == null).ToArray();
                        if (method == "Page.frameNavigated" && !_admissionsStopped && documents.Length == 1 &&
                            Text(root.GetProperty("frame"), "loaderId") == documents[0].Loader) StopAdmissions();
                        else Close();
                    }
                    return;
                }
                var id = Text(root, "requestId");
                if (!Id(id)) throw new FormatException();
                if (method == "Network.requestWillBeSent")
                {
                    _requests.TryGetValue(id!,out affected);
                    Initiation(id!, root);
                    if (_earlyPauses.TryGetValue(id!, out var arrival))
                    {
                        if (arrival.Rejected && _requests.TryGetValue(id!, out var stale)) Fail(stale, "PAUSE_JOIN_EXPIRED");
                        arrival.Ready.TrySetResult(!arrival.Rejected && _requests.ContainsKey(id!));
                    }
                    if(_redirectPauses.TryGetValue(id!,out var hopArrival)) {
                        bool joined=_requests.TryGetValue(id!,out var hop)&&hop.Parent!=null;
                        if(joined&&hopArrival.Rejected)Fail(hop!,"PAUSE_JOIN_EXPIRED");
                        hopArrival.Ready.TrySetResult(joined&&!hopArrival.Rejected);
                    }
                    return;
                }
                if (!_requests.TryGetValue(id!, out var entry)) return;
                affected = entry;
                Expire(entry);
                if (entry.Failure is not null) return;
                switch (method)
                {
                    case "Network.requestWillBeSentExtraInfo":
                        if (entry.Handle is null)
                        {
                            // OBSERVED in a real Chromium profile: ExtraInfo can
                            // precede interception and describe inherited headers.
                            // Such metadata is not proof of host-modified send.
                            if (entry.HeaderReportBeforePause) Fail(entry, "TRANSPORT_REPLAY");
                            entry.HeaderReportBeforePause = true;
                            break;
                        }
                        if (entry.HeaderMetadataMatched) { Fail(entry, "TRANSPORT_REPLAY"); break; }
                        var headers = root.GetProperty("headers");
                        var parents = headers.EnumerateObject().Where(p => p.Name.Equals("traceparent", StringComparison.OrdinalIgnoreCase)).ToArray();
                        if (parents.Length != 1 || parents[0].Value.ValueKind != JsonValueKind.String ||
                            parents[0].Value.GetString() != entry.Handle.TraceParent)
                            Fail(entry, "SEND_IDENTITY_MISMATCH");
                        else entry.HeaderMetadataMatched = true;
                        break;
                    case "Network.responseReceived":
                        if (entry.Response || entry.Finished) { Fail(entry, "TRANSPORT_REPLAY"); break; }
                        var response = root.GetProperty("response");
                        if (Text(root, "frameId") != _context.Frame || Text(root, "loaderId") != entry.Loader ||
                            Text(root, "type") != entry.Type || Flag(response, "fromDiskCache") ||
                            Flag(response, "fromServiceWorker") || Flag(response, "fromPrefetchCache") ||
                            entry.Parent != null && Connection(response) != entry.RedirectConnection)
                            Fail(entry, "RESPONSE_UNSUPPORTED");
                        else entry.Response = true;
                        break;
                    case "Network.loadingFinished":
                        if (entry.Finished) Fail(entry, "TRANSPORT_REPLAY");
                        else if (!entry.Response) Fail(entry, "LIFETIME_INCOMPLETE");
                        else entry.Finished = true;
                        break;
                    case "Network.loadingFailed":
                        // Reduce native network errors to fixed codes. Never
                        // retain/print Chromium's error string or request data.
                        Fail(entry, Text(root, "errorText") switch {
                            "net::ERR_ABORTED" => "REQUEST_ABORTED",
                            "net::ERR_INVALID_ARGUMENT" => "REQUEST_INVALID_ARGUMENT",
                            "net::ERR_EMPTY_RESPONSE" => "REQUEST_EMPTY_RESPONSE",
                            "net::ERR_BLOCKED_BY_CLIENT" => "REQUEST_BLOCKED",
                            _ => "REQUEST_FAILED"
                        });
                        break;
                    case "Network.requestServedFromCache": Fail(entry, "RESPONSE_UNSUPPORTED"); break;
                }
            }
            catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
            {
                // A structurally identified request can fail at its own scope.
                // If identity itself is unreadable, the capture context fails closed.
                if (affected is not null) Fail(affected, "EVENT_UNREADABLE");
                else Close();
            }
        }
    }

    private void Initiation(string id, JsonElement root)
    {
        if (_requests.TryGetValue(id, out var existing)) {
            if(root.TryGetProperty("redirectResponse",out var redirect)) Redirect(id,existing,root,redirect);
            else Fail(existing, "TRANSPORT_REPLAY");
            return;
        }
        if (_admissionsStopped) return;
        if (_requests.Count + _earlyPauses.Count >= _capacity && !_earlyPauses.ContainsKey(id)) return;
        if (root.TryGetProperty("redirectResponse", out _) || Text(root, "frameId") != _context.Frame ||
            (Text(root, "type") == "Document" ? !Id(Text(root, "loaderId")) || Text(root, "loaderId") == _context.Loader
                : Text(root, "loaderId") != _context.Loader || Text(root, "type") != "Fetch")) return;
        var request = root.GetProperty("request");
        var key = RequestKey(request);
        if (key is not null) _requests.Add(id, new Entry(key, _now()) { Loader = Text(root, "loaderId"), Type = Text(root, "type"), Method = Text(request,"method") });
    }

    private void Redirect(string id,Entry post,JsonElement root,JsonElement response)
    {
        Expire(post);
        if(post.Failure!=null)return;
        if(post.Parent==null&&(post.Method!="POST"||post.Type!="Document")) {Fail(post,"TRANSPORT_REPLAY");return;}
        // Only the completed POST's browser lifetime is sealed. The GET is a
        // separate request/handle and can never inherit its trusted UI root.
        if(post.Parent!=null||post.Method!="POST"||post.Type!="Document"||!post.Paused||!post.Continued||post.Response||post.Finished||
            Text(root,"frameId")!=_context.Frame||Text(root,"loaderId")!=post.Loader||Text(root,"type")!="Document"||
            !root.TryGetProperty("request",out var request)||Text(request,"method")!="GET"||
            response.ValueKind!=JsonValueKind.Object||!response.TryGetProperty("status",out var status)||
            !status.TryGetInt32(out var code)||code!=302) {Fail(post,"REDIRECT_UNSUPPORTED");return;}
        if(!response.TryGetProperty("headers",out var headers)||headers.ValueKind!=JsonValueKind.Object||
            !Uri.TryCreate(Text(request,"url"),UriKind.Absolute,out var destination)||RequestKey(request) is not {} nextKey) {
            Fail(post,"REDIRECT_LOCATION_MISMATCH");return;
        }
        var locations=headers.EnumerateObject().Where(p=>p.Name.Equals("Location",StringComparison.OrdinalIgnoreCase)).ToArray();
        // Missing CDP fields leave an unverified candidate. They cannot become
        // a completed receipt merely because the event says 'redirect'.
        if(Text(response,"url") is not {} previousUrl||Connection(response) is not {} connection) {
            Fail(post,"REDIRECT_EVIDENCE_MISSING");return;
        }
        if(locations.Length!=1||locations[0].Value.ValueKind!=JsonValueKind.String||
            !Uri.TryCreate(previousUrl,UriKind.Absolute,out var previous)||
            !Uri.TryCreate(previous,locations[0].Value.GetString(),out var location)||location.AbsoluteUri!=destination.AbsoluteUri||
            RequestKey(previousUrl,"POST")!=post.Key||
            Flag(response,"fromDiskCache")||Flag(response,"fromServiceWorker")||Flag(response,"fromPrefetchCache")) {
            Fail(post,"REDIRECT_LOCATION_MISMATCH");return;
        }
        // The browser observed the original response and its next hop. Actual
        // server completion/owning action still need independent native proof.
        post.Response=true;post.Finished=true;
        _requests[id]=new Entry(nextKey,_now()) {Loader=post.Loader,Type="Document",Method="GET",Parent=post,RedirectConnection=connection};
    }

    /// <summary>
    /// The callback is Fetch.continueRequest only. Header values/command text live
    /// in this bounded invocation and are never attached to a result/handle/report.
    /// Exceptions are reduced to codes; no exception text or CDP payload is logged.
    /// </summary>
    internal async Task<RuntimeWitnessTransportHandle?> PauseAsync(string json, Func<string, Task> continueRequest)
    {
        RuntimeWitnessTransportHandle? handle = null;
        Entry? entry = null;
        string? capturedNativeId = null;
        string command;
        try
        {
            using var document = Parse(json);
            var root = document.RootElement;
            var pauseId = Text(root, "requestId");
            if (!Id(pauseId)) throw new FormatException();
            command = JsonSerializer.Serialize(new { requestId = pauseId });
            var nativeId = Text(root, "networkId");
            var arrived = Id(nativeId) && await AwaitInitiationAsync(nativeId!,Text(root,"redirectedRequestId")).ConfigureAwait(true);
            lock (_gate)
            {
                var networkId = Text(root, "networkId");
                if (arrived && !_closed && !_admissionsStopped && Id(networkId) && _requests.TryGetValue(networkId!, out entry))
                {
                    Expire(entry);
                    if (entry.Paused) Fail(entry, "TRANSPORT_REPLAY");
                    var mismatch = Text(root, "frameId") != _context.Frame ? "PAUSE_FRAME_MISMATCH"
                        // Chromium's interception classification may report XHR for
                        // fetch. The independently captured Network initiation must
                        // still be Fetch (Initiation rejects native XHR). No causal
                        // direct-fetch/A6/A7 gate is relaxed by this transport enum.
                        : (entry.Type == "Document" ? Text(root, "resourceType") != "Document" : Text(root, "resourceType") is not ("Fetch" or "XHR")) ? "PAUSE_PROFILE_UNSUPPORTED"
                        : root.TryGetProperty("responseStatusCode", out _) || root.TryGetProperty("responseErrorReason", out _) ? "PAUSE_STAGE_UNSUPPORTED"
                        : (entry.Parent==null ? root.TryGetProperty("redirectedRequestId",out _) :
                            pauseId==entry.Parent.PauseId||Text(root,"redirectedRequestId")!=entry.Parent.PauseId) ? "PAUSE_REDIRECT_UNSUPPORTED"
                        : RequestKey(root.GetProperty("request")) != entry.Key ? "PAUSE_REQUEST_IDENTITY_MISMATCH" : null;
                    if (entry.Failure is null && mismatch is null)
                    {
                        var rawHeaders = root.GetProperty("request").GetProperty("headers");
                        var properties = rawHeaders.EnumerateObject().ToArray();
                        if (properties.Length <= 256 && properties.All(p => p.Value.ValueKind == JsonValueKind.String &&
                            HeaderName(p.Name) && (p.Value.GetString()?.Length ?? 0) <= 65536 &&
                            !p.Value.GetString()!.Any(c => c is '\r' or '\n')))
                        {
                            handle = new RuntimeWitnessTransportHandle(_context);
                            var headers = properties.Where(p => !p.Name.Equals("traceparent", StringComparison.OrdinalIgnoreCase) &&
                                !p.Name.Equals("tracestate", StringComparison.OrdinalIgnoreCase))
                                .Select(p => new { name = p.Name, value = p.Value.GetString() }).ToList();
                            headers.Add(new { name = "traceparent", value = (string?)handle.TraceParent });
                            command = JsonSerializer.Serialize(new { requestId = pauseId, headers });
                            entry.Paused = true; entry.Handle = handle; entry.PauseId=pauseId;
                            _handles.Add(handle, entry);
                            capturedNativeId = networkId;
                        }
                        else Fail(entry, "HEADER_LIMIT");
                    }
                    else if (entry.Failure is null) Fail(entry, mismatch!);
                }
            }
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            lock (_gate)
            {
                if (entry is not null) Fail(entry, "PAUSE_UNREADABLE");
                else Close();
            }
            throw new InvalidOperationException("RW_S2_PAUSE_UNREADABLE");
        }
        try
        {
            if (handle is not null)
            {
                try { if(entry?.Parent==null) BeforeContinue?.Invoke(capturedNativeId!, handle); }
                catch { lock (_gate) if (entry is not null) Fail(entry, "ROOT_CAPTURE_FAILED"); }
            }
            await continueRequest(command).ConfigureAwait(true);
            lock (_gate) if (entry is not null && handle is not null) entry.Continued = true;
        }
        catch
        {
            lock (_gate) if (entry is not null) Fail(entry, "CONTINUE_FAILED");
            throw new InvalidOperationException("RW_S2_CONTINUE_FAILED");
        }
        return handle;
    }

    private async Task<bool> AwaitInitiationAsync(string nativeId,string? redirectParent=null)
    {
        Arrival arrival;
        lock (_gate)
        {
            if (_closed) return false;
            // Admission fences only block new captures. Retained send instances
            // must still be revoked by a duplicate pause after navigation or
            // capacity exhaustion, including while a redirect join is pending.
            if (_requests.TryGetValue(nativeId, out var retained))
            {
                if (retained.Paused && (redirectParent is null || retained.Parent is not null))
                {
                    Fail(retained, "TRANSPORT_REPLAY");
                    return false;
                }
                if (redirectParent is not null && _redirectPauses.TryGetValue(nativeId, out var duplicate))
                {
                    Fail(retained, "TRANSPORT_REPLAY");
                    duplicate.Rejected = true;
                    duplicate.Ready.TrySetResult(false);
                    return false;
                }
            }
            if (_admissionsStopped) return false;
            if(redirectParent!=null) {
                if(!_requests.TryGetValue(nativeId,out var previous))return false;
                if(previous.Parent!=null)return true;
                if(previous.Method!="POST"||previous.Type!="Document"||previous.PauseId!=redirectParent||previous.Failure!=null)return true;
                if (_redirectPauses.Count >= Math.Min(32, _capacity))
                {
                    // A sent rejection cannot be forgotten when the bounded
                    // tombstone ledger is full. Revoke this POST and retain a
                    // context-wide admission fence instead of evicting identities.
                    Fail(previous, "PAUSE_JOIN_CAPACITY");
                    StopAdmissions();
                    return false;
                }
                arrival=new Arrival();_redirectPauses.Add(nativeId,arrival);
            } else {
            if (_earlyPauses.TryGetValue(nativeId, out var prior) && prior.Rejected) return false;
            if (_requests.ContainsKey(nativeId)) return true;
            if (_earlyPauses.TryGetValue(nativeId, out arrival!))
            {
                arrival.Rejected = true; arrival.Ready.TrySetResult(false); return false;
            }
            if (_earlyPauses.Count >= Math.Min(32, _capacity) || _earlyPauses.Count + _requests.Count >= _capacity)
            {
                StopAdmissions();
                return false;
            }
            arrival = new Arrival(); _earlyPauses.Add(nativeId, arrival);
            }
        }
        try { return await arrival.Ready.Task.WaitAsync(TimeSpan.FromMilliseconds(250)).ConfigureAwait(true); }
        catch (TimeoutException)
        {
            lock (_gate) { arrival.Rejected = true; arrival.Ready.TrySetResult(false); }
            return false;
        }
    }

    internal RuntimeWitnessTransportHandle? HandleForNetworkRequest(string nativeRequestId)
    {
        lock (_gate) return !_closed && _requests.TryGetValue(nativeRequestId, out var entry) ? (entry.Parent??entry).Handle : null;
    }

    internal string? DocumentLoader(RuntimeWitnessTransportHandle handle) {
        lock (_gate) return !_closed && _handles.TryGetValue(handle, out var entry) && entry.Type == "Document" ? entry.Loader : null;
    }

    internal bool IsAwaitingContinuation(RuntimeWitnessTransportHandle handle)
    {
        lock (_gate) return !_closed && _handles.TryGetValue(handle, out var entry) &&
            entry.Failure is null && entry.Paused && !entry.Continued;
    }
    internal RuntimeWitnessTransportResult CandidateStatus(string nativeRequestId)
    {
        lock (_gate)
        {
            if (_closed || !_requests.TryGetValue(nativeRequestId, out var entry))
                return new("UNVERIFIED", "UNVERIFIED_RW_S2_BROWSER_CANDIDATE_UNKNOWN");
            if (entry.Handle is not null) return Status(entry.Handle);
            return new("UNVERIFIED", "UNVERIFIED_RW_S2_BROWSER_" + (entry.Failure ?? "PAUSE_NOT_CAPTURED"));
        }
    }

    internal RuntimeWitnessTransportResult Status(RuntimeWitnessTransportHandle? handle)
    {
        lock (_gate)
        {
            if (_closed) return new("UNVERIFIED", "UNVERIFIED_RW_S2_BROWSER_CONTEXT_CLOSED");
            if (handle is null || !_handles.TryGetValue(handle, out var entry))
                return new("UNVERIFIED", "UNVERIFIED_RW_S2_BROWSER_HANDLE_UNKNOWN");
            Expire(entry);
            if (entry.Failure is not null) return new(entry.Failure == "TRANSPORT_REPLAY" ? "TRACE_STOPPED" : "UNVERIFIED",
                (entry.Failure == "TRANSPORT_REPLAY" ? "TRACE_STOPPED" : "UNVERIFIED") + "_RW_S2_BROWSER_" + entry.Failure);
            return entry.Paused && entry.Continued && entry.HeaderMetadataMatched && entry.Response && entry.Finished
                ? new("BROWSER_CAPTURE_COMPLETE", "RW_S2_BROWSER_CAPTURE_COMPLETE")
                : new("PROVISIONAL", "RW_S2_BROWSER_TRANSPORT_PROVISIONAL");
        }
    }

    // Independent browser lifetime observation, separate from send-header metadata.
    // A downstream S2 gate still needs an actual transport/receiver certificate.
    internal bool BrowserLifetimeComplete(RuntimeWitnessTransportHandle? handle)
    {
        lock (_gate)
        {
            if (_closed || handle is null || !_handles.TryGetValue(handle, out var entry)) return false;
            Expire(entry);
            return entry.Failure is null && entry.Paused && entry.Continued && entry.Response && entry.Finished;
        }
    }

    internal void Close()
    {
        lock (_gate)
        {
            _closed = true;
            foreach (var arrival in _earlyPauses.Values) arrival.Ready.TrySetResult(false);
            foreach (var arrival in _redirectPauses.Values) arrival.Ready.TrySetResult(false);
            _earlyPauses.Clear();
            _redirectPauses.Clear();
            _requests.Clear(); _handles.Clear();
            CryptographicOperations.ZeroMemory(_key);
        }
    }
    internal void StopAdmissions()
    {
        lock (_gate)
        {
            _admissionsStopped = true;
            foreach (var arrival in _earlyPauses.Values) { arrival.Rejected = true; arrival.Ready.TrySetResult(false); }
            foreach (var arrival in _redirectPauses.Values) { arrival.Rejected = true; arrival.Ready.TrySetResult(false); }
        }
    }
    private void Expire(Entry entry)
    {
        var elapsed = _now() - entry.Started;
        // Complete receipts/tombstones survive until document epoch closure.
        if (elapsed < 0 || elapsed >= _leaseMs && !(entry.Paused && entry.Continued &&
            entry.Response && entry.Finished)) Fail(entry, "LEASE_EXPIRED");
    }
    private static void Fail(Entry entry, string code) {
        entry.Failure ??= code;
        if(code=="TRANSPORT_REPLAY"&&entry.Parent!=null)Fail(entry.Parent,code);
    }
    private string? RequestKey(JsonElement request)
    {
        var method = Text(request, "method");
        return RequestKey(Text(request,"url"),method);
    }
    private string? RequestKey(string? rawUrl,string? method)
    {
        if (method is not ("GET" or "POST")) return null;
        if (rawUrl is null || rawUrl.Length > 16384 || !Uri.TryCreate(rawUrl, UriKind.Absolute, out var uri) ||
            uri.Scheme != _origin.Scheme || uri.Host != _origin.Host || uri.Port != _origin.Port || uri.UserInfo.Length != 0) return null;
        // Private, ephemeral equality key only; never exported/persisted. No body is read/hashed.
        return Convert.ToHexString(HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes(method + "\0" + rawUrl)));
    }
    private static long? Connection(JsonElement response)=>response.TryGetProperty("connectionId",out var connection)&&
        connection.TryGetInt64(out var value)&&value>0?value:null;
    private static bool Id(string? value) => value is { Length: > 0 and <= 256 } && value.All(c => c is >= ' ' and <= '~');
    private static bool HeaderName(string value) => value.Length is > 0 and <= 256 &&
        value.All(c => char.IsAsciiLetterOrDigit(c) || "!#$%&'*+-.^_`|~".Contains(c));
    private static string? Text(JsonElement root, string name) => root.TryGetProperty(name, out var value) ? value.GetString() : null;
    private static bool Flag(JsonElement root, string name) => root.TryGetProperty(name, out var value) && value.GetBoolean();
    private static JsonDocument Parse(string json) => json.Length <= 1048576 ? JsonDocument.Parse(json)
        : throw new FormatException();
}
