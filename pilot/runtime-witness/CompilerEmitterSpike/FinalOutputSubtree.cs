using System.Collections.Immutable;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Razor;

namespace Trace.RuntimeWitness.CompilerSpike;

// Identity metadata only. Offsets address the actual observed final TextWriter's
// UTF16 stream and optional owned UTF8 encoder bytes, NOT HTTP response delivery
// or browser parser nodes. Application-callable
// markers remain forgeable. This type cannot issue a GE/GD/G3 certificate.
internal readonly record struct OutputSubtreeRange(long Start, int Length, long Occurrence,
    long Page, int Site, SourceEmitterKind Kind, ImmutableArray<Microsoft.AspNetCore.Razor.Language.SourceSpan> Regions);
internal sealed record OutputSubtreeSnapshot(long RenderId, bool Fault, bool Closed, long Length,
    OutputSubtreeRange[] Ranges)
{
    internal string SinkProfile { get; init; } = "STRING_WRITER";
    internal long ByteLength { get; init; }
    internal OutputByteRange[] ByteRanges { get; init; } = [];
}
internal readonly record struct OutputByteRange(long Start, long Length, long Occurrence, long Page, int Site);

internal static class FinalOutputSubtree
{
    private static readonly object sync = new();
    private static readonly Dictionary<RazorPageBase, Render> renders = new(ReferenceEqualityComparer.Instance);
    private static readonly Dictionary<System.Reflection.Assembly, EmitterSite[]> manifests = new();
    private static readonly Dictionary<System.Reflection.Assembly, SourceArtifactBinding> sourceBindings = new();
    private static readonly AsyncLocal<Frame?> current = new();
    private static long nextRender;
    internal static long AllocateRenderId() => Interlocked.Increment(ref nextRender);
    internal static void InvalidateOpen()
    {
        lock (sync) foreach (var render in renders.Values) render.Fault = true;
    }
    internal static void Reset()
    {
        lock (sync) { foreach (var render in renders.Values) render.Fault = true; manifests.Clear(); sourceBindings.Clear(); }
    }
    internal static void BindSourceArtifact(System.Reflection.Assembly assembly, SourceArtifactBinding binding)
    { lock (sync) sourceBindings.Add(assembly, binding); }
    internal static void RegisterManifest(System.Reflection.Assembly assembly, IReadOnlyList<EmitterSite> sites)
    {
        lock (sync) manifests[assembly] = sites.ToArray();
    }
    private static bool ManifestMatches(RazorPageBase page, IReadOnlyList<EmitterSite> sites)
    {
        return manifests.TryGetValue(page.GetType().Assembly, out var registered) && registered.Length == sites.Count &&
            registered.Where((s, i) => s.Id != sites[i].Id || s.Kind != sites[i].Kind || !s.Spans.SequenceEqual(sites[i].Spans) ||
                !s.Helpers.SequenceEqual(sites[i].Helpers)).Any() == false;
    }
    private sealed record Frame(Render Render, RazorPageBase Page, long Occurrence, long PageId, EmitterSite Site, Frame? Parent)
    { internal bool Closed; }

    internal static Render Begin(RazorPageBase page, IReadOnlyList<EmitterSite> sites, int capacity = 8192)
    {
        lock (sync) {
            if (renders.ContainsKey(page)) throw new InvalidOperationException("SUBTREE_DUPLICATE_PAGE");
            if (renders.Count >= 128) throw new InvalidOperationException("SUBTREE_RENDER_CAPACITY");
            if (sites.Count is < 1 or > 1024 || sites.Sum(s => (long)s.Spans.Length) > 4096)
                throw new InvalidOperationException("SUBTREE_MANIFEST_CAPACITY");
            var render = new Render(page, sites.ToArray(), capacity);
            if (!ManifestMatches(page, sites)) render.Fault = true;
            renders.Add(page, render);
            page.ViewContext.Writer = render.Writer;
            return render;
        }
    }
    internal static IDisposable? Enter(RazorPageBase page, long occurrence, long pageId, int site)
    {
        lock (sync) {
            if (!renders.TryGetValue(page, out var render)) return null;
            if (site < 1 || site > render.Sites.Length || render.Sites[site - 1].Id != site || !render.IsOwner(page)) {
                render.Fault = true; return null;
            }
            var frame = new Frame(render, page, occurrence, pageId, render.Sites[site - 1], current.Value);
            current.Value = frame;
            return new Scope(frame);
        }
    }
    private sealed class Scope(Frame frame) : IDisposable
    {
        public void Dispose()
        {
            lock (sync) {
                if (frame.Closed || !ReferenceEquals(current.Value, frame)) frame.Render.Fault = true;
                frame.Closed = true;
                if (ReferenceEquals(current.Value, frame)) current.Value = frame.Parent;
            }
        }
    }

    internal sealed class Render : IDisposable
    {
        private readonly RazorPageBase page;
        private readonly HttpContext? request;
        private readonly TextWriter? original;
        private readonly int capacity;
        private readonly List<OutputSubtreeRange> ranges = new();
        private readonly List<OutputByteRange> byteRanges = new();
        private readonly OwnedUtf8Output? utf8;
        private readonly OwnedViewBufferOutput? buffer;
        private long byteBefore;
        private long length;
        private bool closed;
        private bool writing;
        private readonly long renderId = AllocateRenderId();
        internal bool Fault;
        internal readonly EmitterSite[] Sites;
        private readonly SourceArtifactBinding? sourceBinding;
        internal TextWriter Writer { get; }
        internal Render(RazorPageBase page, EmitterSite[] sites, int capacity)
        {
            sourceBindings.TryGetValue(page.GetType().Assembly, out sourceBinding);
            this.page = page; request = page.ViewContext.HttpContext;
            original = page.Output; Sites = sites; this.capacity = capacity;
            Fault = request == null || original == null || capacity is < 1 or > 8192 || sites.Length is < 1 or > 1024 ||
                sites.Where((s, i) => s.Id != i + 1 || s.Spans.IsEmpty).Any();
            // Counting forwarded characters cannot certify an arbitrary writer
            // that transforms/buffers them. Only this independently exercised
            // exact StringWriter and closed owned-UTF8 fixture profiles have usable observations.
            utf8 = original as OwnedUtf8Output;
            buffer = original as OwnedViewBufferOutput;
            if (original?.GetType() != typeof(StringWriter) && utf8 == null && buffer == null) Fault = true;
            utf8?.Bind(this);
            buffer?.Bind(this, capacity);
            Writer = new OutputWriter(this, original!);
        }
        internal bool IsOwner(RazorPageBase candidate)
        {
            try { return !closed && request != null && ReferenceEquals(page, candidate) &&
                ReferenceEquals(request, candidate.ViewContext.HttpContext); }
            catch { return false; }
        }
        private bool HasWriter()
        {
            try { return ReferenceEquals(page.Output, Writer); } catch { return false; }
        }
        private Frame? StartWrite()
        {
            lock (sync) {
                if (closed || writing || !IsOwner(page)) Fault = true;
                writing = true;
                byteBefore = utf8?.ByteLength ?? 0;
                return current.Value;
            }
        }
        private void EndWrite(Frame? frame, int count, bool success)
        {
            lock (sync) {
                writing = false;
                if (!success || closed || !IsOwner(page)) { Fault = true; return; }
                if (count == 0) return;
                if (buffer != null) { if (buffer.Fault) Fault = true; return; }
                long start = length;
                if (length > long.MaxValue - count) { Fault = true; return; }
                length += count;
                if (Fault) return;
                if (frame == null || frame.Closed || !ReferenceEquals(frame.Render, this) || !IsOwner(frame.Page) ||
                    ranges.Count >= capacity) { Fault = true; return; }
                ranges.Add(new(start, count, frame.Occurrence, frame.PageId, frame.Site.Id, frame.Site.Kind, frame.Site.Spans));
                if (utf8 is { } sink) {
                    long byteAfter = sink.ByteLength;
                    if (sink.Fault || byteAfter < byteBefore || byteRanges.Count >= capacity) { Fault = true; return; }
                    if (byteAfter > byteBefore) byteRanges.Add(new(byteBefore, byteAfter - byteBefore, frame.Occurrence, frame.PageId, frame.Site.Id));
                }
            }
        }
        internal OutputSubtreeSnapshot Read()
        {
            lock (sync) {
                if (sourceBinding is { IsLive: false }) Fault = true;
                if (utf8 is { Fault: true }) Fault = true;
                if (buffer is { Fault: true }) Fault = true;
                return new(renderId, Fault, closed, buffer?.Length ?? length, Fault ? [] : buffer?.Ranges ?? ranges.ToArray()) {
                    SinkProfile = buffer != null ? "OWNED_MVC_VIEW_BUFFER_UTF8" : utf8 == null ? "STRING_WRITER" : "OWNED_UTF8_ENCODER",
                    ByteLength = buffer?.ByteLength ?? utf8?.ByteLength ?? 0,
                    ByteRanges = Fault ? [] : buffer?.ByteRanges ?? byteRanges.ToArray()
                };
            }
        }
        private void ForwardUtf8(ReadOnlySpan<char> value)
        {
            var frame = current.Value;
            bool valid = frame != null && ReferenceEquals(frame.Render, this) && !frame.Closed && IsOwner(frame.Page);
            if (buffer != null) {
                if (!valid) Fault = true;
                buffer.WriteObserved(this, valid ? new(0, value.Length, frame!.Occurrence, frame.PageId,
                    frame.Site.Id, frame.Site.Kind, frame.Site.Spans) : default, value);
            } else utf8!.WriteObserved(this, valid ? frame!.Occurrence : 0, value);
        }
        // Read the actual page/registry outside the output lock: emitter ingress
        // takes emitter -> output locks, never invert that order here.
        internal bool TryDescribeCompleted(long occurrence, out EmitterOccurrence actual, out EmitterSite source,
            out CompiledViewSubject? view)
        {
            actual = default; source = default; view = null;
            try {
                if (sourceBinding == null || !ReferenceEquals(page.ViewContext.HttpContext, request) ||
                    !EmitterRuntime.TryDescribeCompleted(page, occurrence, out actual, out source, out var binding) ||
                    !ReferenceEquals(binding, sourceBinding) || !sourceBinding.TryDescribe(page.GetType(), out view)) return false;
                return true;
            } catch { actual = default; source = default; view = null; return false; }
        }
        public void Dispose()
        {
            lock (sync) {
                if (closed || writing || !IsOwner(page) || !HasWriter()) Fault = true;
                if (!closed) {
                    utf8?.Complete(this);
                    buffer?.Complete(this);
                    closed = true;
                    // Do not overwrite a writer installed by application code.
                    if (HasWriter()) page.ViewContext.Writer = original!;
                    renders.Remove(page);
                }
            }
        }
        private sealed class OutputWriter : TextWriter
        {
            private readonly Render render;
            private readonly TextWriter inner;
            internal OutputWriter(Render render, TextWriter inner)
            { this.render = render; this.inner = inner; base.NewLine = inner.NewLine; }
            public override Encoding Encoding => inner.Encoding;
            public override IFormatProvider FormatProvider => inner.FormatProvider;
            [System.Diagnostics.CodeAnalysis.AllowNull]
            public override string NewLine { get => inner.NewLine; set { base.NewLine = value; inner.NewLine = value; } }
            public override void Write(char value)
            {
                var frame = render.StartWrite(); bool success = false;
                try { if (render.utf8 != null || render.buffer != null) render.ForwardUtf8(value.ToString()); else inner.Write(value); success = true; } finally { render.EndWrite(frame, 1, success); }
            }
            public override void Write(string? value)
            {
                var frame = render.StartWrite(); bool success = false;
                try { if (render.utf8 != null || render.buffer != null) render.ForwardUtf8(value.AsSpan()); else inner.Write(value); success = true; } finally { render.EndWrite(frame, value?.Length ?? 0, success); }
            }
            public override void Write(char[] buffer, int index, int count)
            {
                var frame = render.StartWrite(); bool success = false;
                try { if (render.utf8 != null || render.buffer != null) render.ForwardUtf8(buffer.AsSpan(index, count)); else inner.Write(buffer, index, count); success = true; } finally { render.EndWrite(frame, count, success); }
            }
            public override void Write(ReadOnlySpan<char> buffer)
            {
                var frame = render.StartWrite(); bool success = false;
                try { if (render.utf8 != null || render.buffer != null) render.ForwardUtf8(buffer); else inner.Write(buffer); success = true; } finally { render.EndWrite(frame, buffer.Length, success); }
            }
            public override async Task WriteAsync(char value)
            {
                var frame = render.StartWrite(); bool success = false;
                try { if (render.utf8 != null || render.buffer != null) render.ForwardUtf8(value.ToString()); else await inner.WriteAsync(value); success = true; } finally { render.EndWrite(frame, 1, success); }
            }
            public override async Task WriteAsync(string? value)
            {
                var frame = render.StartWrite(); bool success = false;
                try { if (render.utf8 != null || render.buffer != null) render.ForwardUtf8(value.AsSpan()); else await inner.WriteAsync(value); success = true; } finally { render.EndWrite(frame, value?.Length ?? 0, success); }
            }
            public override async Task WriteAsync(char[] buffer, int index, int count)
            {
                var frame = render.StartWrite(); bool success = false;
                try { if (render.utf8 != null || render.buffer != null) render.ForwardUtf8(buffer.AsSpan(index, count)); else await inner.WriteAsync(buffer, index, count); success = true; } finally { render.EndWrite(frame, count, success); }
            }
            public override async Task WriteAsync(ReadOnlyMemory<char> buffer, CancellationToken cancellationToken = default)
            {
                var frame = render.StartWrite(); bool success = false;
                try { if (render.utf8 != null || render.buffer != null) { cancellationToken.ThrowIfCancellationRequested(); render.ForwardUtf8(buffer.Span); } else await inner.WriteAsync(buffer, cancellationToken); success = true; } finally { render.EndWrite(frame, buffer.Length, success); }
            }
            public override void Flush() => inner.Flush();
            public override Task FlushAsync() => inner.FlushAsync();
            // This wrapper never owns/closes the application's writer.
        }
    }
}
