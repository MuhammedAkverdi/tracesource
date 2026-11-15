extern alias G8Host;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using G8Host::Trace.RuntimeWitness.G8ResponseSpike;

namespace Trace.Browser.Trace;

// Real provider used by MainWindow and the product fixture. An absent trusted
// host registration leaves Razor unverified; HTML retains its existing provider.
internal sealed class UiSourceRazorAuthority : IUiSourceAuthorityProvider, IDisposable
{
    const string LiteralWorld = "trace-g8-owned-literal";
    // Same conservative document-start mutation model as the G8 browser
    // prototype: initial parser insertions are allowed, writes/removals and
    // every post-parse mutation leave a permanent tombstone. The private
    // isolated world is never page-issued source authority.
    const string LiteralObserver = """
        (()=>{
          let parsed=false,dirty=document.readyState!=='loading',count=0;
          const consume=rows=>{try{for(const r of rows){
            if(++count>8192){dirty=true;return;}
            if(r.type!=='childList'||r.removedNodes.length||parsed)dirty=true;
          }}catch{dirty=true;}};
          const observer=new MutationObserver(consume);
          observer.observe(document,{subtree:true,childList:true,attributes:true,characterData:true});
          document.addEventListener('readystatechange',()=>{
            if(document.readyState!=='loading'){consume(observer.takeRecords());parsed=true;}
          },true);
          Object.defineProperty(globalThis,'__traceG8LiteralUntouched',{value:()=>{
            consume(observer.takeRecords());return parsed&&!dirty&&document.readyState!=='loading';
          },writable:false,configurable:false});
        })();
        """;
    readonly UiSourceDocumentAuthority html = new();
    readonly UiSourceMvcRazorAuthority? mvc;
    readonly OwnedRazorSourceRegistration? registration;
    readonly RuntimeWitnessOwnedBrowserTarget? target;
    readonly Uri? address;
    CoreWebView2? core;
    string? request, frame, loader;
    RuntimeWitnessTransportHandle? initialTransport;
    string? sentRequest;
    int initialSends;
    int requests, responses;
    bool failed, eligible, finished, documentLoaded, navigationCompleted;
    string invalidation = "G8_RAZOR_BROWSER_INVALIDATED";
    Task? population;
    readonly List<string> lifecycle = new();
    internal string DiagnosticLifecycle => string.Join(",", lifecycle);
    internal object? MvcBrowserState=>mvc?.BrowserState;
    void Mark(string value) { if (lifecycle.Count < 32) lifecycle.Add(value); }
    OwnedRazorSourceRegistration.Proof? proof;
    UiSourceVerificationContext? verifiedContext;
    OwnedRazorSourceRegistration.Proof? verifiedProof;
    string diagnostic = "G8_RAZOR_NOT_READ";
    internal string Diagnostic { get => mvc?.Diagnostic ?? diagnostic; private set => diagnostic = value; }
    internal UiSourceRazorAuthority() { }
    internal UiSourceRazorAuthority(OwnedRazorSourceRegistration registration,
        RuntimeWitnessOwnedBrowserTarget target, Uri address)
    { this.registration = registration; this.target = target; this.address = address; }
    internal UiSourceRazorAuthority(OwnedMvcRazorRegistration registration,
        RuntimeWitnessOwnedBrowserTarget target, Uri address, string node, string parser)
    { mvc = new(new MvcSourceRegistration.Local(registration), target, address, node, parser); }
    internal UiSourceRazorAuthority(MvcSourceRegistration registration,
        RuntimeWitnessOwnedBrowserTarget target, string node, string parser)
    { mvc = new(registration, target, null, node, parser); }

    internal async Task AttachAsync(CoreWebView2 browser)
    {
        if (core != null) return;
        core = browser; await html.AttachAsync(browser);
        if (mvc != null) { await mvc.AttachAsync(browser,html); return; }
        if (registration != null && target != null) {
            using var tree = JsonDocument.Parse(await browser.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}"));
            var prior = tree.RootElement.GetProperty("frameTree").GetProperty("frame");
            var context = new RuntimeWitnessBrowserContext(target.Instance, target.Instance, Guid.NewGuid(), 1,
                Guid.Empty, prior.GetProperty("id").GetString()!, prior.GetProperty("loaderId").GetString()!);
            browser.AddWebResourceRequestedFilter(address!.AbsoluteUri, CoreWebView2WebResourceContext.Document);
            browser.WebResourceRequested += (_, args) => {
                if (args.Request.Uri != address.AbsoluteUri) return;
                if (++initialSends != 1 || args.Request.Method != "GET" || args.Request.Headers.Contains("traceparent") ||
                    args.Request.Headers.Contains("tracestate") || !target.Current) { failed = true; return; }
                // Reuse S2's host-only transport handle. Its opaque identities
                // are correlation metadata only; native request/OS peer and
                // the independently received send header remain mandatory.
                initialTransport = new RuntimeWitnessTransportHandle(context);
                args.Request.Headers.SetHeader("traceparent", initialTransport.TraceParent);
            };
            browser.GetDevToolsProtocolEventReceiver("Network.requestWillBeSentExtraInfo").DevToolsProtocolEventReceived += (_, e) => {
                try {
                    if (initialTransport == null) return;
                    using var doc = JsonDocument.Parse(e.ParameterObjectAsJson); var row = doc.RootElement;
                    var parents = row.GetProperty("headers").EnumerateObject().Where(p => p.Name.Equals("traceparent", StringComparison.OrdinalIgnoreCase)).ToArray();
                    if (parents.Length == 1 && parents[0].Value.GetString() == initialTransport.TraceParent) {
                        if (sentRequest != null) { failed = true; return; }
                        sentRequest = row.GetProperty("requestId").GetString();
                    }
                } catch { failed = true; }
            };
        }
        browser.NavigationStarting += (_, _) => { proof = null; verifiedContext = null; verifiedProof = null; failed = false; eligible = finished = documentLoaded = navigationCompleted = false; population = null;
            request = frame = loader = null; requests = responses = 0; lifecycle.Clear(); Mark("NAV_START"); };
        browser.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent").DevToolsProtocolEventReceived += (_, e) => {
            if (registration == null) return;
            try {
                using var doc = JsonDocument.Parse(e.ParameterObjectAsJson); var row = doc.RootElement;
                if (row.GetProperty("request").GetProperty("url").GetString() != address!.AbsoluteUri) return;
                if (++requests != 1 || row.GetProperty("type").GetString() != "Document" ||
                    row.GetProperty("request").GetProperty("method").GetString() != "GET" || row.TryGetProperty("redirectResponse", out var redirect)) { failed = true; return; }
                request = row.GetProperty("requestId").GetString(); frame = row.GetProperty("frameId").GetString(); loader = row.GetProperty("loaderId").GetString();
                Mark("DOCUMENT_REQUEST");
            } catch { failed = true; }
        };
        browser.GetDevToolsProtocolEventReceiver("Network.responseReceived").DevToolsProtocolEventReceived += (_, e) => {
            if (registration == null) return;
            try {
                using var doc = JsonDocument.Parse(e.ParameterObjectAsJson); var row = doc.RootElement;
                if (row.GetProperty("requestId").GetString() != request) return;
                var response = row.GetProperty("response");
                var headers = response.GetProperty("headers");
                var charset = headers.EnumerateObject().Where(p => p.Name.Equals("content-type", StringComparison.OrdinalIgnoreCase)).ToArray();
                eligible = row.GetProperty("frameId").GetString() == frame && row.GetProperty("loaderId").GetString() == loader &&
                    response.GetProperty("url").GetString() == address!.AbsoluteUri && response.GetProperty("status").GetInt32() == 200 &&
                    charset.Length == 1 && charset[0].Value.GetString()?.Replace(" ", "", StringComparison.Ordinal).ToLowerInvariant() == "text/html;charset=utf-8" &&
                    !headers.EnumerateObject().Any(p => p.Name.Equals("content-encoding", StringComparison.OrdinalIgnoreCase)) &&
                    (!response.TryGetProperty("fromDiskCache", out var cache) || !cache.GetBoolean()) &&
                    (!response.TryGetProperty("fromServiceWorker", out var worker) || !worker.GetBoolean());
            } catch { failed = true; }
        };
        foreach (var name in new[] { "Network.loadingFailed", "Network.requestServedFromCache" })
            browser.GetDevToolsProtocolEventReceiver(name).DevToolsProtocolEventReceived += (_, e) => {
                try { using var doc = JsonDocument.Parse(e.ParameterObjectAsJson);
                    if (doc.RootElement.GetProperty("requestId").GetString() == request) failed = true;
                } catch { failed = true; }
            };
        browser.GetDevToolsProtocolEventReceiver("Network.loadingFinished").DevToolsProtocolEventReceived += (_, e) => {
            try { using var doc = JsonDocument.Parse(e.ParameterObjectAsJson);
                if (doc.RootElement.GetProperty("requestId").GetString() == request) finished = true;
            } catch { failed = true; }
        };
        browser.WebResourceResponseReceived += Received;
        browser.GetDevToolsProtocolEventReceiver("Page.domContentEventFired").DevToolsProtocolEventReceived += (_, _) => {
            Mark("DOM_CONTENT");
            if (request == null || documentLoaded) { failed = true; return; }
            // DOM mutation events and this parser-complete event share the CDP
            // stream. WebView2 NavigationCompleted can arrive before the CDP
            // document reset, so it cannot fence that stream's parser lifecycle.
            // Start the fence BEFORE population; no subsequent reset/mutation is
            // exempt. A3 independently seals document-start raw-target history.
            documentLoaded = true;
            population = browser.CallDevToolsProtocolMethodAsync("DOM.getDocument", "{\"depth\":-1,\"pierce\":false}");
        };
        browser.NavigationCompleted += (_, e) => {
            Mark("NAV_COMPLETE");
            if (!e.IsSuccess) { failed = true; return; }
            navigationCompleted = true;
        };
        foreach (var name in new[] { "DOM.childNodeInserted", "DOM.childNodeRemoved", "DOM.attributeModified", "DOM.attributeRemoved", "DOM.characterDataModified", "DOM.documentUpdated" })
            browser.GetDevToolsProtocolEventReceiver(name).DevToolsProtocolEventReceived += (_, _) => {
                Mark(name + (documentLoaded ? "_FENCED" : "_PARSING"));
                if (documentLoaded) {
                    if (!failed) invalidation = "G8_RAZOR_" + name.Replace('.', '_').ToUpperInvariant() +
                        (population?.IsCompletedSuccessfully == true ? "_AFTER_POPULATION" : "_DURING_POPULATION");
                    failed = true;
                }
            };
        await browser.CallDevToolsProtocolMethodAsync("DOM.enable", "{}");
        await browser.CallDevToolsProtocolMethodAsync("Page.enable", "{}");
        if (registration != null)
            await browser.CallDevToolsProtocolMethodAsync("Page.addScriptToEvaluateOnNewDocument",
                JsonSerializer.Serialize(new { source = LiteralObserver, worldName = LiteralWorld }));
        // Populate the DOM agent before navigation, while there is no owned
        // document to certify. Its first document/cache initialization must not
        // overlap the parser-complete fence of the actual response. No event is
        // ignored after CDP DOMContentLoaded, including documentUpdated.
        await browser.CallDevToolsProtocolMethodAsync("DOM.getDocument", "{\"depth\":-1,\"pierce\":false}");
    }
    async void Received(object? sender, CoreWebView2WebResourceResponseReceivedEventArgs args)
    {
        if (registration == null || args.Request.Uri != address!.AbsoluteUri) return;
        try {
            if (++responses != 1 || requests != 1 || args.Request.Method != "GET" || args.Response.StatusCode != 200 ||
                args.Response.Headers.Contains("content-encoding") ||
                args.Response.Headers.GetHeader("content-type")?.Replace(" ", "", StringComparison.Ordinal).ToLowerInvariant() != "text/html;charset=utf-8") { failed = true; return; }
            using var stream = await args.Response.GetContentAsync();
            if (stream == null) { failed = true; return; }
            using var bytes = new MemoryStream(); using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            var buffer = new byte[16384];
            try {
                int count;
                while ((count = await stream.ReadAsync(buffer, timeout.Token)) != 0) {
                    if (bytes.Length + count > 4 * 1024 * 1024) { failed = true; return; }
                    bytes.Write(buffer, 0, count);
                }
                var actual = bytes.ToArray();
                try {
                    // This Razor profile proves the exact UTF-8 Content-Type and
                    // live Chromium decoder separately; the HTML provider's
                    // blanket charset veto is not its decoder contract.
                    if (actual.AsSpan().StartsWith(new byte[] { 0xef, 0xbb, 0xbf })) { failed = true; return; }
                    try { _ = new UTF8Encoding(false, true).GetCharCount(actual); }
                    catch (DecoderFallbackException) { failed = true; return; }
                    // Native completion can follow the immutable browser stream.
                    // Every retry performs the SAME typed producer read.
                    for (int i = 0; i < 100 && !failed && requests == 1 && responses == 1; i++) {
                        proof = registration.VerifyResponse(actual);
                        if (proof != null) break;
                        await Task.Delay(10);
                    }
                } finally { Array.Clear(actual); }
            } finally { Array.Clear(buffer); if (bytes.TryGetBuffer(out var memory)) memory.AsSpan().Clear(); }
        } catch { failed = true; invalidation = "G8_RAZOR_NATIVE_RESPONSE_READ_FAILED"; }
    }
    internal async Task SynchronizeAsync() { if (mvc != null) await mvc.SynchronizeAsync(); else if (population != null) await population; }
    public void Dispose() { failed = true; mvc?.Dispose(); }
    bool Current => !failed && eligible && finished && documentLoaded && navigationCompleted && initialSends == 1 && initialTransport != null && sentRequest == request && population?.IsCompletedSuccessfully == true && requests == 1 && responses == 1 && proof?.Current == true && target?.Current == true;
    public async Task<UiSourceAuthorityReceipt?> VerifyAsync(UiSourceVerificationContext context)
    {
        if (mvc != null && (context.Origin.Primary?.TemplateKind == "RAZOR" || context.Origin.Primary?.Status == TemplateOriginStatus.Transform))
            return await mvc.VerifyAsync(context);
        if (context.Origin.Primary?.TemplateKind != "RAZOR") return await html.VerifyAsync(context);
        await SynchronizeAsync();
        Diagnostic = failed ? invalidation : proof == null ? registration?.Diagnostic ?? "G8_RAZOR_REGISTRATION_MISSING" :
            !eligible ? "G8_RAZOR_RESPONSE_INELIGIBLE" : !finished ? "G8_RAZOR_RESPONSE_NOT_FINISHED" : "G8_RAZOR_BROWSER_BINDING_REQUIRED";
        if (!Current || core == null || target == null || proof?.Peer is not { } peer ||
            !ReferenceEquals(context.Window?.Core, core) || context.Window?.Failure != null ||
            context.Window?.MainFrameId != frame || context.Window?.LoaderId != loader ||
            !await target.ReadAsync(core) || !await target.OwnsNetworkPeerAsync(peer.ClientPid, peer.ClientTicks)) return null;
        var document = new VerifiedDocument(this, proof, context);
        Diagnostic = "G8_RAZOR_SOURCE_SPAN_MISMATCH";
        if (!document.SourceMatches(context)) return null;
        await core.CallDevToolsProtocolMethodAsync("DOM.getDocument", "{\"depth\":-1,\"pierce\":false}");
        using var tree = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}"));
        var current = tree.RootElement.GetProperty("frameTree").GetProperty("frame");
        Diagnostic = "G8_RAZOR_CURRENT_LOADER_MISMATCH";
        if (current.GetProperty("id").GetString() != frame || current.GetProperty("loaderId").GetString() != loader) return null;
        // Isolated Chromium primitives cannot be replaced by page JavaScript.
        // Replay the exact source/parser bytes and compare the entire live tree.
        // A3's sealed document-start parser/mutation facts still bind raw target.
        using var world = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.createIsolatedWorld",
            JsonSerializer.Serialize(new { frameId = frame, worldName = LiteralWorld })));
        int worldId = world.RootElement.GetProperty("executionContextId").GetInt32();
        var expression = "(()=>{const intact=globalThis.__traceG8LiteralUntouched;if(typeof intact!=='function'||!intact())return false;const s=" + JsonSerializer.Serialize(proof.SourceText) + ";const p=new DOMParser().parseFromString(s,'text/html');" +
            "const blocked=d=>!!d.querySelector('script,iframe,frame,object,embed,template,svg,math,base,link,meta[http-equiv]')||" +
            "Array.from(d.querySelectorAll('*')).some(e=>Array.from(e.attributes).some(a=>/^on/i.test(a.name)));" +
            "const shape=n=>[n.nodeType,n.nodeName,n.nodeValue,Array.from(n.attributes||[]).map(a=>[a.name,a.value]),Array.from(n.childNodes).map(shape)];" +
            "const metas=Array.from(p.querySelectorAll('meta[charset]'));return document.characterSet.toLowerCase()==='utf-8'&&metas.length<=1&&" +
            "metas.every(m=>m.getAttribute('charset').toLowerCase()==='utf-8')&&!blocked(p)&&!blocked(document)&&JSON.stringify(shape(p))===JSON.stringify(shape(document))&&intact();})()";
        using var replay = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate",
            JsonSerializer.Serialize(new { expression, contextId = worldId, returnByValue = true })));
        Diagnostic = "G8_RAZOR_PARSER_REPLAY_MISMATCH";
        if (replay.RootElement.TryGetProperty("exceptionDetails", out _) ||
            replay.RootElement.GetProperty("result").GetProperty("value").ValueKind != JsonValueKind.True ||
            !await target.ReadAsync(core) || !Current) return null;
        verifiedContext = context; verifiedProof = proof;
        Diagnostic = "G8_RAZOR_OWNED_LITERAL_READY";
        return UiSourceAuthorityReceipt.OwnedLiteralRazor(context, document);
    }
    internal sealed class VerifiedDocument
    {
        readonly UiSourceRazorAuthority owner;
        readonly OwnedRazorSourceRegistration.Proof source;
        readonly UiSourceVerificationContext bound;
        internal VerifiedDocument(UiSourceRazorAuthority owner, OwnedRazorSourceRegistration.Proof source, UiSourceVerificationContext context)
        { this.owner = owner; this.source = source; bound = context; }
        internal string SourceHash => source.SourceHash;
        internal string Loader => owner.loader!;
        internal bool Current => owner.Current && ReferenceEquals(owner.proof, source) && source.Current &&
            ReferenceEquals(owner.verifiedContext, bound) && ReferenceEquals(owner.verifiedProof, source);
        internal bool Matches(UiSourceVerificationContext context)
            => Current && SourceMatches(context);
        internal bool SourceMatches(UiSourceVerificationContext context)
        {
            if (!ReferenceEquals(context, bound) || !owner.Current || !source.Current || context.Origin.Primary is not { TemplateKind: "RAZOR", Level: 0 } candidate) return false;
            var files = context.Recomputed.Files.Where(f => f.RepositoryId == candidate.RepositoryId && f.Path == candidate.SourcePath).ToArray();
            if (files.Length != 1 || files[0].Kind != "RAZOR" || files[0].SourceSha256 != SourceHash ||
                "/" + files[0].Path != source.Identifier ||
                candidate.AnalyzedSnapshotSha256 != context.Recomputed.SnapshotSha256) return false;
            var text = source.SourceText;
            int Offset(int line, int column) {
                if (line < 1 || column < 0) return -1;
                int pos = 0;
                for (int i = 1; i < line; i++) { pos = text.IndexOf('\n', pos); if (pos < 0) return -1; pos++; }
                int end = text.IndexOf('\n', pos); if (end < 0) end = text.Length;
                return column <= end - pos ? pos + column : -1;
            }
            int start = Offset(candidate.StartLine!.Value, candidate.StartColumn!.Value);
            int endOffset = Offset(candidate.EndLine!.Value, candidate.EndColumn!.Value);
            return start >= 0 && endOffset > start && source.Covers(start, endOffset - start);
        }
    }
}
