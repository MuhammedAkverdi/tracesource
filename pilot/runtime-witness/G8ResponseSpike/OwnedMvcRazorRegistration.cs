using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Rendering;
using Microsoft.AspNetCore.Mvc.ViewEngines;
using Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers;
using Microsoft.AspNetCore.Razor.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Trace.ReceivingRequestSpike;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.G8ResponseSpike;

// Owns the actual compiler/load/view engine/render, rather than accepting emitter
// JSON or promoting the older whole-document literal lease. Payload comparison
// is transient. A proof is still NOT browser, A3 or source admission authority.
internal sealed class OwnedMvcRazorRegistration : IDisposable
{
    internal sealed record Source(string Root, string Identifier, string[] Imports);
    sealed record Page(OwnedRazorBuild Build, SourceArtifactBinding Binding, Type Type, string Image);
    sealed record Literal(OutputByteRange Output, string Identifier, string SourceHash, int Start, int Length);
    sealed class Entry(ulong request) {
        internal readonly ulong Request = request;
        internal CompletedResponseLedger.Ticket? Ticket;
        internal byte[]? Hash;
        internal Literal[] Literals = [];
        internal bool Failed;
        internal MvcSourceRegistration.Peer? Socket;
    }
    readonly object sync = new();
    readonly ReceivingRequestRuntime receiver;
    readonly CompletedResponseLedger ledger;
    readonly Dictionary<string, Page> pages = new(StringComparer.Ordinal);
    readonly List<Entry> entries = [];
    readonly AsyncLocal<Entry?> rendering = new();
    bool closed, configured;
    string? lookupFailure;
    readonly int capacity;
    static readonly UTF8Encoding Utf8 = new(false, true);
    private OwnedMvcRazorRegistration(ReceivingRequestRuntime receiver, int capacity)
    { this.receiver = receiver; ledger = new(receiver, capacity); this.capacity = capacity; }

    internal static OwnedMvcRazorRegistration Open(ReceivingRequestRuntime receiver,
        IReadOnlyList<Source> sources, IReadOnlyList<string> references, string outputDirectory, int capacity = 256)
    {
        if (capacity is < 1 or > 8192 || sources.Count is < 1 or > 64 ||
            sources.Select(s => s.Identifier).Distinct(StringComparer.Ordinal).Count() != sources.Count ||
            !Path.IsPathFullyQualified(outputDirectory) || !Directory.Exists(outputDirectory) ||
            Directory.EnumerateFileSystemEntries(outputDirectory).Any()) throw new InvalidOperationException("G8_MVC_REGISTRATION_INPUT_UNSUPPORTED");
        var result = new OwnedMvcRazorRegistration(receiver, capacity);
        try {
            foreach (var source in sources) {
                var root = Path.GetFullPath(source.Root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
                if (Path.GetFullPath(outputDirectory).StartsWith(root, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("G8_MVC_REGISTRATION_OUTPUT_IN_SOURCE");
                var build = OwnedRazorBuild.CompileMvcSourceTree(source.Root, source.Identifier, source.Imports, references);
                SourceArtifactBinding? binding = null;
                string image = Path.Combine(outputDirectory, Guid.NewGuid().ToString("N") + ".dll");
                try {
                    using (var stream = new FileStream(image, FileMode.CreateNew, FileAccess.Write, FileShare.None)) stream.Write(build.Image);
                    binding = build.LoadPinned(image);
                    var item = new RazorCompiledItemLoader().LoadItems(binding.Assembly).Single();
                    if (item.Identifier != source.Identifier || !binding.TryDescribe(item.Type, out _))
                        throw new InvalidOperationException("G8_MVC_REGISTRATION_COMPILED_VIEW_MISMATCH");
                    result.pages.Add(source.Identifier, new(build, binding, item.Type, image));
                    if (!build.IsNoOutputViewStart) EmitterRuntime.RegisterBound(binding, binding.Assembly, build.Source, build.Sites);
                } catch { binding?.Dispose(); build.Dispose(); throw; }
            }
            return result;
        } catch { result.Dispose(); throw; }
    }

    // Explicit host bootstrap only. The real MVC controller supplies ViewContext,
    // ViewData/model and route data; no fixture model/route callback is accepted.
    internal void ConfigureServices(IServiceCollection services)
    {
        lock (sync) {
            if (closed || configured) throw new InvalidOperationException("G8_MVC_REGISTRATION_REPLAY");
            ConfigureServices(services, _ => this);
            configured = true;
        }
    }
    internal static void ConfigureServices(IServiceCollection services, Func<IServiceProvider, OwnedMvcRazorRegistration> owner)
    {
            var pools = services.Where(s => s.ServiceType == typeof(IViewBufferScope)).ToArray();
            if (pools.Length != 1) throw new InvalidOperationException("G8_MVC_BUFFER_POOL_UNAVAILABLE");
            var pool = pools[0]; services.Remove(pool);
            services.Add(new ServiceDescriptor(typeof(IViewBufferScope), p => new OwnedMvcBufferTree.BufferScope(
                (IViewBufferScope)(pool.ImplementationInstance ?? pool.ImplementationFactory?.Invoke(p) ??
                    ActivatorUtilities.CreateInstance(p, pool.ImplementationType!))), pool.Lifetime));
            services.RemoveAll<IRazorViewEngine>(); services.RemoveAll<ICompositeViewEngine>();
            services.AddSingleton<Engine>(p => new Engine(owner(p), p));
            services.AddSingleton<IRazorViewEngine>(p => p.GetRequiredService<Engine>());
            services.AddSingleton<ICompositeViewEngine>(p => p.GetRequiredService<Engine>());
    }
    bool Live(Entry entry)
    {
        if (closed || entry.Failed || entry.Hash == null || entry.Ticket == null || pages.Values.Any(p => !p.Build.IsLive || !p.Binding.IsLive)) return false;
        var completion = ledger.Read(entry.Ticket);
        var emitter = ledger.ReadEmitter(entry.Ticket);
        var native = receiver.Snapshot().Where(r => r.Request == entry.Request).ToArray();
        return completion is { State: "OBSERVED", NativeCompleted: true } &&
            native.Length == 1 && native[0] is { State: ReceiveState.Completed, Outcome: 0 } &&
            emitter is { State: "OBSERVED", Snapshot: { Closed: true, Fault: false } } &&
            emitter.Snapshot.ByteLength == completion.SourceByteLength && emitter.Builds.Length > 0 &&
            emitter.Builds.All(b => pages.TryGetValue(b.CompiledView.Identifier, out var p) &&
                b.Build?.ImageSha256 == p.Build.Read()?.ImageSha256 &&
                b.CompiledView.SourceChecksum.Equals(Convert.ToHexStringLower(SHA256.HashData(Utf8.GetBytes(p.Build.Source))), StringComparison.OrdinalIgnoreCase));
    }
    internal string Diagnostic { get { lock (sync) {
        if (closed) return "G8_MVC_REGISTRATION_CLOSED";
        if (entries.Count == 0) return "G8_MVC_REQUEST_MISSING";
        var entry = entries.Last();
        return entry.Failed ? "G8_MVC_RENDER_FAILED" : ledger.Read(entry.Ticket).State != "OBSERVED" ? ledger.Read(entry.Ticket).Code :
            Live(entry) ? lookupFailure ?? "G8_MVC_REQUEST_EMITTER_READY" : "G8_MVC_REQUEST_EMITTER_UNAVAILABLE";
    } } }

    internal Proof? VerifyResponse(ReadOnlySpan<byte> received)
    {
        var hash = SHA256.HashData(received);
        try { return VerifyHash(hash); } finally { Array.Clear(hash); }
    }
    // Host channel supplies a measured response hash, never a Ticket or source
    // locator. Every read rechecks uniqueness against the retained history.
    internal Proof? VerifyHash(ReadOnlySpan<byte> receivedHash)
    {
        if (receivedHash.Length != 32) return null;
        var hash = receivedHash.ToArray();
        try { lock (sync) {
            // Never select the first/nearest/latest identical response. Even an
            // incomplete second occurrence makes byte-only selection ambiguous.
            var matches = entries.Where(e => e.Hash != null && CryptographicOperations.FixedTimeEquals(e.Hash, hash)).ToArray();
            lookupFailure = matches.Length == 0 ? "G8_MVC_RESPONSE_HASH_MISMATCH" : matches.Length > 1 ? "G8_MVC_RESPONSE_AMBIGUOUS" : null;
            return matches.Length == 1 && Live(matches[0]) ? Proof.Open(this, matches[0]) : null;
        } } finally { Array.Clear(hash); }
    }
    async Task Render(ViewContext context, RazorView view)
    {
        if (rendering.Value != null) { await view.RenderAsync(context); return; }
        Entry entry;
        lock (sync) {
            ulong request = receiver.Owning(context.HttpContext);
            if (closed || request == 0 || entries.Count >= capacity || entries.Any(e => e.Request == request))
                throw new InvalidOperationException("G8_MVC_REQUEST_OWNER_UNAVAILABLE");
            entry = new(request); entries.Add(entry);
            entry.Socket = MvcSocketWitness.Capture(receiver, context.HttpContext);
        }
        var prior = context.Writer;
        var tree = new OwnedMvcBufferTree(context.HttpContext);
        var output = new ReceivingMvcResponse(receiver, context.HttpContext, tree);
        rendering.Value = entry;
        try {
            context.Writer = tree.Writer;
            await view.RenderAsync(context);
            tree.Dispose();
            var snapshot = tree.Read();
            if (snapshot.Fault || !snapshot.Closed) throw new InvalidOperationException("G8_MVC_RENDER_LINEAGE_UNAVAILABLE");
            var bytes = tree.CopyBytes();
            try {
                var literals = new List<Literal>();
                foreach (var group in snapshot.ByteRanges.GroupBy(r => (r.Occurrence, r.Page, r.Site))) {
                    var chunks = group.OrderBy(r => r.Start).ToArray();
                    long endByte = chunks[0].Start;
                    foreach (var chunk in chunks) { if (chunk.Start != endByte || chunk.Length <= 0) { endByte = -1; break; } endByte += chunk.Length; }
                    if (endByte <= chunks[0].Start) continue;
                    var range = chunks[0] with { Length = endByte - chunks[0].Start };
                    var origin = snapshot.Ranges.Where(r => r.Occurrence == range.Occurrence && r.Page == range.Page && r.Site == range.Site).ToArray();
                    if (origin.Length == 0 || origin[0].Kind != SourceEmitterKind.Literal ||
                        origin.Any(r => r.Kind != origin[0].Kind || !r.Regions.SequenceEqual(origin[0].Regions))) continue;
                    var spans = origin[0].Regions.OrderBy(s => s.AbsoluteIndex).ToArray();
                    if (spans.Length == 0 || !pages.TryGetValue(spans[0].FilePath, out var page)) continue;
                    int start = spans[0].AbsoluteIndex, end = start;
                    foreach (var span in spans) { if (span.FilePath != spans[0].FilePath || span.AbsoluteIndex != end) { end = -1; break; } end += span.Length; }
                    if (end <= start || end > page.Build.Source.Length || range.Start < 0 || range.Start + range.Length > bytes.LongLength) continue;
                    var literal = Utf8.GetBytes(page.Build.Source.AsSpan(start, end - start).ToString());
                    try {
                        if (range.Length == literal.LongLength && bytes.AsSpan((int)range.Start, (int)range.Length).SequenceEqual(literal))
                            literals.Add(new(range, spans[0].FilePath, Convert.ToHexStringLower(SHA256.HashData(Utf8.GetBytes(page.Build.Source))), start, end - start));
                    } finally { Array.Clear(literal); }
                }
                lock (sync) { entry.Hash = SHA256.HashData(bytes); entry.Literals = literals.ToArray(); entry.Ticket = ledger.Register(output); }
                context.HttpContext.Response.ContentType = "text/html; charset=utf-8";
                context.HttpContext.Response.ContentLength = bytes.LongLength;
            } finally { Array.Clear(bytes); }
            await output.WriteAsync(context.HttpContext.RequestAborted);
        } catch { lock (sync) entry.Failed = true; throw; }
        finally { if (!tree.Read().Closed) tree.Dispose(); rendering.Value = null; context.Writer = prior; }
    }
    internal sealed record Opening(string Identifier, string SourceHash, int SourceStart, int SourceLength,
        long ByteStart, long ByteLength, long Render, long Page, int Site, long EmitterOccurrence, int Occurrence);
    internal sealed class Proof
    {
        readonly OwnedMvcRazorRegistration owner;
        readonly Entry entry;
        private Proof(OwnedMvcRazorRegistration owner, Entry entry) { this.owner = owner; this.entry = entry; }
        internal static Proof? Open(OwnedMvcRazorRegistration owner, object token) {
            lock (owner.sync) return token is Entry entry && owner.entries.Contains(entry) && owner.Live(entry) ? new(owner, entry) : null;
        }
        internal bool Current { get { lock (owner.sync) return owner.Live(entry); } }
        internal bool SameTicket(Proof other) => ReferenceEquals(owner, other.owner) && ReferenceEquals(entry, other.entry);
        internal ReceivingRequestRuntime.SourceDocumentPeer.Transport? Peer { get { lock (owner.sync) return owner.Live(entry) ? owner.receiver.DocumentPeer(entry.Request)?.Peer : null; } }
        internal MvcSourceRegistration.Peer? DocumentSocket { get { lock (owner.sync) {
            var native = Peer; var socket = entry.Socket;
            return native != null && socket != null && native.ServerPid == socket.ServerPid && native.ServerTicks == socket.ServerTicks &&
                native.ClientPid == socket.ClientPid && native.ClientTicks == socket.ClientTicks ? socket : null;
        } } }
        internal string? SourceText(string identifier) { lock (owner.sync) return owner.Live(entry) && owner.pages.TryGetValue(identifier, out var p) ? p.Build.Source : null; }
        // The located parser supplies output byte boundaries, not source identity
        // or occurrence. All source fields originate in this SAME native Ticket.
        internal Opening? MapOpening(long start, long length)
        {
            lock (owner.sync) {
                if (!owner.Live(entry) || start < 0 || length <= 0 || start > long.MaxValue - length) return null;
                var matches = entry.Literals.Where(l => l.Output.Start <= start && l.Output.Start + l.Output.Length >= start + length).ToArray();
                if (matches.Length != 1) return null;
                var match = matches[0]; var text = owner.pages[match.Identifier].Build.Source;
                var bytes = Utf8.GetBytes(text.AsSpan(match.Start, match.Length).ToString());
                try {
                    int prefix = checked((int)(start - match.Output.Start)), size = checked((int)length);
                    // Strict decoding rejects an offset inside a UTF8 code point.
                    int sourceStart = match.Start + Utf8.GetCharCount(bytes.AsSpan(0, prefix));
                    int sourceLength = Utf8.GetCharCount(bytes.AsSpan(prefix, size));
                    var snapshot = owner.ledger.ReadEmitter(entry.Ticket).Snapshot!;
                    // Order the actual output executions for the source site.
                    int occurrence = entry.Literals.Where(l => l.Identifier == match.Identifier && l.Output.Site == match.Output.Site)
                        .Select(l => l.Output).OrderBy(r => r.Start).Select(r => r.Occurrence).Distinct().TakeWhile(o => o != match.Output.Occurrence).Count() + 1;
                    return new(match.Identifier, match.SourceHash, sourceStart, sourceLength, start, length,
                        snapshot.RenderId, match.Output.Page, match.Output.Site, match.Output.Occurrence, occurrence);
                } catch (Exception e) when (e is DecoderFallbackException or OverflowException or ArgumentOutOfRangeException) { return null; }
                finally { Array.Clear(bytes); }
            }
        }
    }
    sealed class View(OwnedMvcRazorRegistration owner, RazorView view) : IView
    { public string Path => view.Path; public Task RenderAsync(ViewContext context) => owner.Render(context, view); }
    sealed class Engine(OwnedMvcRazorRegistration owner, IServiceProvider services) : IRazorViewEngine, ICompositeViewEngine
    {
        public IReadOnlyList<IViewEngine> ViewEngines => [this];
        string? Resolve(string? executing, string name, ActionContext? context = null) {
            if (owner.pages.ContainsKey(name)) return name;
            var candidates = new[] { executing == null ? null : System.IO.Path.GetDirectoryName(executing)?.Replace('\\','/') + "/" + name + (name.EndsWith(".cshtml", StringComparison.Ordinal) ? "" : ".cshtml"),
                "/Views/" + context?.RouteData.Values["controller"] + "/" + name + ".cshtml", "/Views/Shared/" + name + ".cshtml", "/Views/Shared/" + name + "/Default.cshtml" }
                .Where(p => p != null && owner.pages.ContainsKey(p)).Distinct(StringComparer.Ordinal).ToArray();
            return candidates.Length == 1 ? candidates[0] : null;
        }
        RazorPage Page(string path) { var page = (RazorPage)Activator.CreateInstance(owner.pages[path].Type)!; page.Path = path; return page; }
        ViewEngineResult Find(string? executing, string name, bool main, ActionContext? context) {
            string? path = Resolve(executing, name, context);
            if (path == null) return ViewEngineResult.NotFound(name, []);
            var starts = main ? owner.pages.Keys.Where(p => p.EndsWith("/_ViewStart.cshtml", StringComparison.Ordinal) && path.StartsWith(p[..^"_ViewStart.cshtml".Length], StringComparison.Ordinal))
                .OrderBy(p => p.Length).Select(Page).Cast<IRazorPage>().ToArray() : [];
            return ViewEngineResult.Found(path, new View(owner, new RazorView(this, services.GetRequiredService<IRazorPageActivator>(), starts, Page(path),
                HtmlEncoder.Default, services.GetRequiredService<DiagnosticListener>())));
        }
        public ViewEngineResult FindView(ActionContext c, string n, bool main) => Find(null, n, main, c);
        public ViewEngineResult GetView(string? p, string n, bool main) => Find(p, n, main, null);
        public RazorPageResult FindPage(ActionContext c, string n) => Resolve(null, n, c) is string p ? new(p, Page(p)) : new(n, []);
        public RazorPageResult GetPage(string? p, string n) => Resolve(p, n) is string path ? new(path, Page(path)) : new(n, []);
        public string GetAbsolutePath(string? p, string? n) => n == null ? "" : Resolve(p, n) ?? n;
    }
    public void Dispose() { lock (sync) {
        if (closed) return; closed = true; ledger.Dispose();
        foreach (var entry in entries) if (entry.Hash != null) Array.Clear(entry.Hash);
        foreach (var page in pages.Values) { page.Binding.Dispose(); page.Build.Dispose(); }
    } }
}
