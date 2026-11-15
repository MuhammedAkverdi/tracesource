using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.RuntimeWitness.ControllerComposition;

namespace Trace.Browser.Trace;

/// <summary>
/// Explicitly opted-in local browser transport bridge, separate from the read-only
/// A7 verifier. Opening it does not enable an S2 capability or promote a card. The
/// caller still needs OS-pinned S1 admission and exact final A1/A2/A6/A7 root proof.
/// Only direct Fetch requests are supported; native navigation has no certificate.
/// </summary>
internal sealed class RuntimeWitnessBrowserBridge : IAsyncDisposable
{
    private static readonly ConditionalWeakTable<CoreWebView2, RuntimeWitnessBrowserBridge> Owners = new();
    private static readonly object OwnerGate = new();
    private static readonly string[] Events = ["Network.requestWillBeSent", "Network.requestWillBeSentExtraInfo",
        "Network.responseReceived", "Network.loadingFinished", "Network.loadingFailed", "Network.requestServedFromCache",
        "Page.frameNavigated", "Page.navigatedWithinDocument", "Page.frameDetached"];
    private readonly CoreWebView2 _core;
    private readonly List<(CoreWebView2DevToolsProtocolEventReceiver Receiver,
        EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> Handler)> _receivers = [];
    private readonly HashSet<Task> _pending = [];
    private readonly object _gate = new();
    private RuntimeWitnessRequestTransport? _transport;
    private RuntimeWitnessRootRequestCollector? _roots;
    private BrowserCdpVerifier? _rootVerifier;
    private IDisposable? _networkLease;
    private bool _closing;
    private bool _fetchOwned;
    private RuntimeWitnessOwnedBrowserTarget? _ownedTarget;
    private RuntimeWitnessProductIngress? _ingress;
    private ProductTransaction? _transaction;
    internal string LastProductCode { get; private set; } = "UNVERIFIED_RW_S2_PRODUCT_ROOT";
    internal string LastRootArmCode { get; private set; } = "UNVERIFIED_RW_S2_ROOT_ARM_MISSING";
    internal async Task WaitForBrowserLifetimeAsync(ExecutionAuthority authority)
    {
        long deadline = Environment.TickCount64 + 5000;
        while (!_closing && _roots?.BrowserLifetimeFor(authority) != true && Environment.TickCount64 < deadline)
            await Task.Delay(25);
        // A deadline never creates evidence. The collector/composer must still
        // re-read exact native request completion and the closed A7 fence.
    }
    internal sealed class ProductTransaction(RuntimeWitnessBrowserBridge owner, RuntimeWitnessRootRequestHandle handle)
    {
        internal bool Matches(RuntimeWitnessRootRequestCollector roots, RuntimeWitnessRootRequestHandle candidate) =>
            !owner._closing && ReferenceEquals(owner._transaction, this) && ReferenceEquals(owner._roots, roots) &&
            ReferenceEquals(handle, candidate) && owner._ingress?.Read() == true;
    }
    internal sealed record ProductControllerRead(string State, string Code, Guid Interaction,
        ulong ReceivingRequest, Guid Mvid, int Token, string Document, string Hash, int Start, int Length,
        string Controller,string Action,string HttpMethod);

    internal async Task<ProductControllerRead?> ReadControllerAsync(ExecutionAuthority authority,
        Func<Task<RuntimeWitnessBrowserLaunch?>> freshLaunch)
    {
        LastProductCode = _roots?.ArmStatusCode(authority) ?? "UNVERIFIED_RW_S2_PRODUCT_ROOT";
        if (_closing || _roots is not { } roots || _ingress is not { } ingress ||
            roots.SingleCompletedFor(authority) is not { } handle || roots.TrustedRequest(handle) is not { } root) return null;
        var identity = root.Identity;
        LastProductCode = "UNVERIFIED_RW_S2_PRODUCT_LAUNCH_G1";
        if (await freshLaunch() != ingress.Launch) { LastProductCode = "UNVERIFIED_RW_S2_PRODUCT_LAUNCH_CHANGED"; return null; }
        if (!await ReadOwnedTargetAsync()) { LastProductCode = "UNVERIFIED_RW_S2_PRODUCT_G1_REVOKED"; return null; }
        if (!ingress.Read()) { LastProductCode = ingress.Failure; return null; }
        var first = await ingress.ReadControllerAsync(identity);
        LastProductCode = "UNVERIFIED_RW_S2_PRODUCT_NATIVE_BROKER";
        if (first == null) { LastProductCode = ingress.Failure; return null; }
        LastProductCode = "UNVERIFIED_RW_S2_PRODUCT_NETWORK_PEER";
        if (!await ReadOwnedNetworkPeerAsync(first.ClientPid, first.ClientTicks) ||
            await freshLaunch() != ingress.Launch || !await ReadOwnedTargetAsync()) return null;
        // Final server read repeats S1, native completion/outcome, the OS peer
        // sealed in this request's own window, method and source for the SAME
        // retained server handle. A different request/source cannot join.
        var final = await ingress.ReadControllerAsync(identity);
        LastProductCode = "UNVERIFIED_RW_S2_PRODUCT_FINAL_READ";
        if (final == null || final != first || _closing || !ingress.Read() || root.Identity != identity ||
            roots.SingleCompletedFor(authority) != handle || _transaction != null) return null;
        var transaction = new ProductTransaction(this, handle);
        try {
            _transaction = transaction;
            LastProductCode = "RW_S2_PRODUCT_TRANSACTION";
            return roots.ConsumeProduct(handle, transaction, admitted => {
                if (admitted.Authority != RootAuthority.CertifiedProduct || admitted.Read() != RootState.Complete ||
                    admitted.Identity != identity || !transaction.Matches(roots, handle)) return null!;
                return new ProductControllerRead("CONFIRMED", "RW_S2_CONTROLLER_WEB_PRODUCT", identity.Interaction,
                    final.Request, final.Mvid, final.Token, final.Document, final.Hash, final.Start, final.Length,
                    final.Controller,final.Action,final.HttpMethod);
            });
        } finally { _transaction = null; }
    }

    internal static async Task<RuntimeWitnessBrowserBridge> OpenProductAsync(CoreWebView2 core,
        RuntimeWitnessBrowserLaunch launch, Uri origin, RuntimeWitnessOwnedBrowserTarget ownedTarget)
    {
        var ingress = RuntimeWitnessProductIngress.Open(launch);
        try {
            var bridge = await OpenAsync(core, launch.Session, launch.Process, origin, ownedTarget);
            bridge._ingress = ingress;
            if (!ingress.Read()) { await bridge.DisposeAsync(); throw new InvalidOperationException(); }
            return bridge;
        } catch { ingress.Dispose(); throw new InvalidOperationException("UNVERIFIED_RW_S2_PRODUCT_INGRESS"); }
    }

    private RuntimeWitnessBrowserBridge(CoreWebView2 core) => _core = core;

    internal static async Task<RuntimeWitnessBrowserBridge> OpenAsync(CoreWebView2 core,
        Guid session, Guid webProcessCandidate, Uri localOrigin, RuntimeWitnessOwnedBrowserTarget? ownedTarget = null)
    {
        var bridge = new RuntimeWitnessBrowserBridge(core);
        lock (OwnerGate)
        {
            if (Owners.TryGetValue(core, out _)) throw new InvalidOperationException("RW_S2_BROWSER_BRIDGE_ALREADY_OPEN");
            Owners.Add(core, bridge);
        }
        try
        {
            if (ownedTarget != null && !await ownedTarget.ReadAsync(core)) throw new InvalidOperationException();
            bridge._ownedTarget = ownedTarget;
            using var tree = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}"));
            var root = tree.RootElement.GetProperty("frameTree");
            // Multi-frame support needs its own causal/document certificate.
            if (root.TryGetProperty("childFrames", out var children) && children.GetArrayLength() != 0)
                throw new InvalidOperationException();
            var frame = root.GetProperty("frame");
            var context = new RuntimeWitnessBrowserContext(session, ownedTarget?.Instance ?? Guid.NewGuid(), Guid.NewGuid(), 1,
                webProcessCandidate, frame.GetProperty("id").GetString()!, frame.GetProperty("loaderId").GetString()!);
            bridge._transport = new RuntimeWitnessRequestTransport(context, localOrigin);
            bridge._roots = new RuntimeWitnessRootRequestCollector(bridge._transport);
            foreach (var method in Events)
            {
                EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> handler = (_, args) =>
                    bridge._transport?.Observe(method, args.ParameterObjectAsJson);
                bridge.Subscribe(method, handler);
            }
            bridge.Subscribe("Fetch.requestPaused", (_, args) => bridge.OnPause(args.ParameterObjectAsJson));
            await core.CallDevToolsProtocolMethodAsync("Network.enable",
                "{\"maxPostDataSize\":0,\"maxResourceBufferSize\":0,\"maxTotalBufferSize\":0}");
            await core.CallDevToolsProtocolMethodAsync("Page.enable", "{}");
            // The origin is validated by the collector. It is a candidate filter,
            // never an OS process pin. No global extra header or page API is used.
            var pattern = localOrigin.GetLeftPart(UriPartial.Authority) + "/*";
            bridge._fetchOwned = true; // Even a failed enable must be cleaned up.
            await core.CallDevToolsProtocolMethodAsync("Fetch.enable", JsonSerializer.Serialize(new {
                patterns = new[] { new { urlPattern = pattern, resourceType = "Fetch", requestStage = "Request" },
                    new { urlPattern = pattern, resourceType = "XHR", requestStage = "Request" },
                    new { urlPattern = pattern, resourceType = "Document", requestStage = "Request" } }
            }));
            return bridge;
        }
        catch
        {
            await bridge.DisposeAsync();
            throw new InvalidOperationException("RW_S2_BROWSER_BRIDGE_OPEN_FAILED");
        }
    }

    private void Subscribe(string method, EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> handler)
    {
        var receiver = _core.GetDevToolsProtocolEventReceiver(method);
        receiver.DevToolsProtocolEventReceived += handler;
        _receivers.Add((receiver, handler));
    }

    private void OnPause(string json)
    {
        lock (_gate)
        {
            if (_closing) return; // Dispose disables Fetch and releases native pauses.
            var task = ContinueAsync(json);
            _pending.Add(task);
            _ = ForgetAsync(task);
        }
    }

    private async Task ForgetAsync(Task task)
    {
        await task;
        lock (_gate) _pending.Remove(task);
    }

    private async Task ContinueAsync(string json)
    {
        try
        {
            if (_transport is { } transport)
            {
                if (_roots is { } roots) await roots.AwaitCaptureScopeAsync();
                await transport.PauseAsync(json, async command => {
                    await _core.CallDevToolsProtocolMethodAsync("Fetch.continueRequest", command);
                });
            }
        }
        catch
        {
            // Never log raw protocol input, command arguments, headers or COM errors.
            // A known failed continuation revokes its own ticket in the collector.
            // Keep independently completed receipts; stop admitting new candidates.
            // An unreadable event already closed the context inside the collector.
            _transport?.StopAdmissions();
            try { await _core.CallDevToolsProtocolMethodAsync("Fetch.disable", "{}"); } catch { }
        }
    }

    internal RuntimeWitnessTransportHandle? HandleForNetworkRequest(string nativeRequestId) =>
        _transport?.HandleForNetworkRequest(nativeRequestId);
    internal RuntimeWitnessTransportResult Status(RuntimeWitnessTransportHandle? handle) =>
        _transport?.Status(handle) ?? new("UNVERIFIED", "UNVERIFIED_RW_S2_BROWSER_CONTEXT_CLOSED");
    internal bool BrowserLifetimeComplete(RuntimeWitnessTransportHandle? handle) =>
        _transport?.BrowserLifetimeComplete(handle) == true;

    internal RuntimeWitnessRootRequestResult BeginRootArm(ExecutionAuthority authority, NetworkCausalityStream stream,
        NetworkCausalityRegistry registry, BrowserCdpVerifier verifier, BrowserCdpWindow window, NavigationCausalityStream? navigation = null,
        NavigationCdpVerifier? navVerifier = null, NavigationCdpWindow? navWindow = null)
    {
        if (!ReferenceEquals(window.Core, _core) || _roots is not { } roots || _closing ||
            _rootVerifier is not null && !ReferenceEquals(_rootVerifier, verifier))
            return new("UNVERIFIED", "UNVERIFIED_RW_S2_ROOT_ARM_SCOPE_MISMATCH");
        if (_networkLease is null)
        {
            _networkLease = verifier.RetainRuntimeWitnessNetwork(_core);
            if (_networkLease is null) return new("UNVERIFIED", "UNVERIFIED_RW_S2_ROOT_NETWORK_LEASE_MISSING");
            _rootVerifier = verifier;
        }
        var result = navigation != null && navVerifier != null && navWindow != null
            ? roots.BeginNavigationArm(authority, stream, registry, verifier, window, navigation, navVerifier, navWindow)
            : roots.BeginArm(authority, stream, registry, verifier, window);
        LastRootArmCode = result.Code;
        return result;
    }
    internal void EndRootArm(ExecutionAuthority authority) => _roots?.EndArm(authority);
    internal RuntimeWitnessRootRequestHandle? RootHandleFor(RuntimeWitnessTransportHandle? handle) => _roots?.HandleFor(handle);
    internal global::Trace.RuntimeWitness.ControllerComposition.ITrustedBrowserRequest? TrustedRootFor(RuntimeWitnessRootRequestHandle? handle) =>
        _roots?.TrustedRequest(handle);
    // Fresh native target/profile/process read. This is G1 only; the caller must
    // additionally bind the same accepted transport to authenticated S1 before
    // any CertifiedProduct root or controller/source card can be returned.
    internal async Task<bool> ReadOwnedTargetAsync()
    {
        if(_closing||_ownedTarget is not { } target)return false;
        var valid=await target.ReadAsync(_core);
        return !_closing&&ReferenceEquals(_ownedTarget,target)&&valid;
    }
    internal async Task<bool> ReadOwnedNetworkPeerAsync(int pid,long ticks)
    {
        if(_closing||_ownedTarget is not { } target)return false;
        var valid=await target.OwnsNetworkPeerAsync(pid,ticks);
        return !_closing&&ReferenceEquals(_ownedTarget,target)&&valid;
    }
    internal RuntimeWitnessRootRequestResult RootStatus(RuntimeWitnessRootRequestHandle? handle) =>
        _roots?.Status(handle) ?? new("UNVERIFIED", "UNVERIFIED_RW_S2_ROOT_CONTEXT_CLOSED");

    public async ValueTask DisposeAsync()
    {
        lock (_gate) _closing = true;
        _ingress?.Dispose(); _ingress = null;
        _roots?.Close();
        _transport?.Close();
        if (_fetchOwned)
        {
            try { await _core.CallDevToolsProtocolMethodAsync("Fetch.disable", "{}"); } catch { }
            _fetchOwned = false;
        }
        foreach (var (receiver, handler) in _receivers) receiver.DevToolsProtocolEventReceived -= handler;
        _receivers.Clear();
        Task[] pending;
        lock (_gate) pending = [.. _pending];
        await Task.WhenAll(pending);
        _networkLease?.Dispose(); _networkLease = null; _rootVerifier = null;
        lock (OwnerGate) if (Owners.TryGetValue(_core, out var owner) && ReferenceEquals(owner, this)) Owners.Remove(_core);
        // A7 owns its Network/Runtime collection. Do not disable those domains.
    }
}
