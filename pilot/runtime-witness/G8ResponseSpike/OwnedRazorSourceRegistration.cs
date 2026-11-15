using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Rendering;
using Microsoft.AspNetCore.Mvc.ViewEngines;
using Microsoft.AspNetCore.Mvc.ViewFeatures;
using Microsoft.Extensions.DependencyInjection;
using Trace.ReceivingRequestSpike;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.G8ResponseSpike;

// A separate, intentionally narrow admission path. The host owns the actual
// compile/load/render, rather than promoting caller supplied OBSERVED rows.
// Only an unmodified literal whole document is eligible; no customer execution,
// helper, layout, expression, runtime compilation of customer code or script.
internal sealed class OwnedRazorSourceRegistration : IDisposable
{
    readonly object sync = new();
    readonly ReceivingRequestRuntime receiver;
    readonly CompletedResponseLedger ledger;
    readonly OwnedRazorBuild build;
    readonly SourceArtifactBinding binding;
    readonly Type pageType;
    readonly byte[] source;
    readonly string sourceHash, identifier;
    CompletedResponseLedger.Ticket? ticket;
    ulong request;
    bool rendered, failed, closed;
    internal string Identifier => identifier;
    internal string SourceHash => sourceHash;
    internal string SourceText => new UTF8Encoding(false, true).GetString(source);
    internal string Diagnostic {
        get { lock (sync) {
            var completed = ledger.Read(ticket); var emitter = ledger.ReadEmitter(ticket);
            return closed ? "G8_OWNED_SOURCE_CLOSED" : failed ? "G8_OWNED_RENDER_FAILED" :
                completed.State != "OBSERVED" ? completed.Code : emitter.State != "OBSERVED" ? emitter.Code :
                receiver.TransportPeer(request) == null ? "G8_OWNED_PEER_UNAVAILABLE" : Live() ? "G8_OWNED_SOURCE_READY" : "G8_OWNED_SOURCE_BINDING_UNAVAILABLE";
        } }
    }

    private OwnedRazorSourceRegistration(ReceivingRequestRuntime receiver, OwnedRazorBuild build,
        SourceArtifactBinding binding, string identifier)
    {
        this.receiver = receiver; this.build = build; this.binding = binding; this.identifier = identifier;
        ledger = new(receiver);
        pageType = new Microsoft.AspNetCore.Razor.Hosting.RazorCompiledItemLoader().LoadItems(binding.Assembly).Single().Type;
        source = new UTF8Encoding(false, true).GetBytes(build.Source);
        sourceHash = Convert.ToHexStringLower(SHA256.HashData(source));
        if (!binding.TryDescribe(pageType, out var compiled) || compiled!.Identifier != identifier ||
            !compiled.SourceChecksum.Equals(sourceHash, StringComparison.OrdinalIgnoreCase) ||
            build.Sites.Length == 0 || build.Sites.Any(s => s.Kind != SourceEmitterKind.Literal || s.Helpers.Length != 0))
            throw new InvalidOperationException("G8_OWNED_LITERAL_PROFILE_REQUIRED");
        EmitterRuntime.RegisterBound(binding, binding.Assembly, build.Source, build.Sites);
    }

    // Trusted bootstrap input is a source tree, never a PE, certificate, enum,
    // receipt or caller callback. The generated PE is loaded only after equality
    // with the private actual compiler transaction's image.
    internal static OwnedRazorSourceRegistration Open(ReceivingRequestRuntime receiver,
        string root, string identifier, IReadOnlyList<string> imports, string image)
    {
        var output = Path.GetFullPath(image);
        var sourceRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!Path.IsPathFullyQualified(image) || output.StartsWith(sourceRoot, StringComparison.OrdinalIgnoreCase) || File.Exists(output))
            throw new InvalidOperationException("G8_OWNED_BUILD_OUTPUT_PATH_UNSUPPORTED");
        var build = OwnedRazorBuild.CompileSourceTree(root, identifier, imports);
        SourceArtifactBinding? binding = null;
        try {
            using (var destination = new FileStream(output, FileMode.CreateNew, FileAccess.Write, FileShare.None)) destination.Write(build.Image);
            binding = build.LoadPinned(output);
            return new(receiver, build, binding, identifier);
        } catch { binding?.Dispose(); build.Dispose(); throw; }
    }

    internal async Task RenderAsync(HttpContext http)
    {
        lock (sync) {
            if (closed || rendered || http.Request.Method != "GET") { failed = true; http.Response.StatusCode = 409; return; }
            rendered = true; request = receiver.Owning(http);
            if (request == 0) { failed = true; http.Response.StatusCode = 503; return; }
        }
        try {
            var page = (RazorPage)Activator.CreateInstance(pageType)!;
            var data = new ViewDataDictionary<object>(new EmptyModelMetadataProvider(), new ModelStateDictionary());
            page.ViewContext = new ViewContext { ViewData = data, HttpContext = http, Writer = new StringWriter() };
            pageType.GetProperty("ViewData")!.SetValue(page, data); page.HtmlEncoder = HtmlEncoder.Default;
            var tree = new OwnedMvcBufferTree(http);
            var output = new ReceivingMvcResponse(receiver, http, tree);
            var view = new RazorView(new Engine(), http.RequestServices.GetRequiredService<IRazorPageActivator>(), [], page,
                HtmlEncoder.Default, http.RequestServices.GetRequiredService<System.Diagnostics.DiagnosticListener>());
            var context = new ViewContext(new ActionContext(http, new Microsoft.AspNetCore.Routing.RouteData(), new ActionDescriptor()),
                view, data, new TempDataDictionary(http, new TempData()), tree.Writer, new HtmlHelperOptions());
            try { await view.RenderAsync(context); } finally { tree.Dispose(); }
            var actual = tree.CopyBytes();
            try {
                if (!actual.AsSpan().SequenceEqual(source)) throw new InvalidOperationException("G8_OWNED_RENDER_SOURCE_BYTES_MISMATCH");
            } finally { Array.Clear(actual); }
            http.Response.ContentType = "text/html; charset=utf-8";
            http.Response.ContentLength = source.LongLength;
            lock (sync) ticket = ledger.Register(output);
            await output.WriteAsync();
        } catch { lock (sync) failed = true; throw; }
    }

    internal Proof? VerifyResponse(ReadOnlySpan<byte> received)
    {
        lock (sync) {
            if (!received.SequenceEqual(source) || !Live()) return null;
            return new Proof(this);
        }
    }
    bool Live()
    {
        if (closed || failed || !rendered || ticket == null || !build.IsLive || !binding.IsLive) return false;
        var completed = ledger.Read(ticket);
        var emitter = ledger.ReadEmitter(ticket);
        var native = receiver.Snapshot().Where(r => r.Request == request).ToArray();
        if (completed.State != "OBSERVED" || !completed.NativeCompleted || completed.SourceByteLength != source.LongLength ||
            native.Length != 1 || native[0].State != ReceiveState.Completed || native[0].Outcome != 0 ||
            emitter.State != "OBSERVED" || emitter.Snapshot is not { Closed: true, Fault: false } snapshot ||
            snapshot.ByteLength != source.LongLength || emitter.Builds.Length == 0 ||
            emitter.Builds.Any(b => b.Build?.ImageSha256 != build.Read()?.ImageSha256 ||
                b.CompiledView.Identifier != identifier || !b.CompiledView.SourceChecksum.Equals(sourceHash, StringComparison.OrdinalIgnoreCase)) ||
            emitter.Helpers.Any(h => h.State != "OBSERVED" || h.Executions.Length != 0) ||
            snapshot.Ranges.Length == 0 || snapshot.Ranges.Any(r => r.Kind != SourceEmitterKind.Literal)) return false;
        return true;
    }
    // Constructor is private to the producer. The proof keeps live typed owners,
    // not a cached boolean or deserialized source/checksum/emitter row.
    internal sealed class Proof
    {
        readonly OwnedRazorSourceRegistration owner;
        internal Proof(OwnedRazorSourceRegistration owner) { this.owner = owner; }
        internal bool Current { get { lock (owner.sync) return owner.Live(); } }
        internal string Identifier => owner.identifier;
        internal string SourceHash => owner.sourceHash;
        internal string SourceText => owner.SourceText;
        internal TcpProcessPeer? Peer { get { lock (owner.sync) return owner.Live() ? owner.receiver.TransportPeer(owner.request) : null; } }
        internal bool Covers(int start, int length)
        {
            lock (owner.sync) {
                if (!owner.Live() || start < 0 || length <= 0) return false;
                var rows = owner.ledger.ReadEmitter(owner.ticket).Snapshot!.Ranges;
                return rows.Any(r => r.Regions.Any(s => s.FilePath == owner.identifier &&
                    s.AbsoluteIndex <= start && (long)s.AbsoluteIndex + s.Length >= (long)start + length));
            }
        }
    }
    public void Dispose() { lock (sync) { if (closed) return; closed = true; ledger.Dispose(); binding.Dispose(); build.Dispose(); Array.Clear(source); } }
    sealed class TempData : ITempDataProvider
    {
        public IDictionary<string, object> LoadTempData(HttpContext c) => new Dictionary<string, object>();
        public void SaveTempData(HttpContext c, IDictionary<string, object> values) { }
    }
    sealed class Engine : IRazorViewEngine
    {
        public ViewEngineResult FindView(ActionContext c, string n, bool main) => ViewEngineResult.NotFound(n, []);
        public ViewEngineResult GetView(string? p, string n, bool main) => ViewEngineResult.NotFound(n, []);
        public RazorPageResult FindPage(ActionContext c, string n) => new(n, []);
        public RazorPageResult GetPage(string? p, string n) => new(n, []);
        public string GetAbsolutePath(string? p, string? n) => n ?? "";
    }
}
