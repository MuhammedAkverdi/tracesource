using System.Text;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Html;
using Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers;

namespace Trace.RuntimeWitness.CompilerSpike;

// Closed fixture-owned MVC buffer profile. The framework moves/clears/drains
// actual ViewBuffers; source labels travel with private IHtmlContent instances.
// No HTTP delivery, native callsite or browser parser authority is asserted.
internal sealed class OwnedViewBufferOutput : TextWriter
{
    private readonly object sync = new();
    private readonly BufferScope scope = new();
    private readonly OwnedUtf8Output encoder = new();
    private readonly List<OutputSubtreeRange> ranges = new();
    private readonly List<OutputByteRange> bytes = new();
    private IHtmlContentBuilder pending;
    private object? owner;
    private bool fault, closed, draining;
    private int writes;
    private int capacity = 8192;
    private long length;
    internal OwnedViewBufferOutput() { pending = NewBuffer(); encoder.Bind(this); }
    // MVC's ViewBuffer is internal in the offline net9 profile. Resolve the
    // exact framework type; no application-selected type or fallback builder.
    private IHtmlContentBuilder NewBuffer()
    {
        var type = typeof(IViewBufferScope).Assembly.GetType("Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers.ViewBuffer", throwOnError: true)!;
        return (IHtmlContentBuilder)Activator.CreateInstance(type, scope, "TRACE_OWNED_BUFFER", 16)!;
    }
    public override Encoding Encoding => encoder.Encoding;
    internal bool Fault { get { lock (sync) return fault || encoder.Fault; } }
    internal long Length { get { lock (sync) return length; } }
    internal long ByteLength => encoder.ByteLength;
    internal OutputSubtreeRange[] Ranges { get { lock (sync) return ranges.ToArray(); } }
    internal OutputByteRange[] ByteRanges { get { lock (sync) return bytes.ToArray(); } }
    internal byte[] CopyBytes() => encoder.CopyBytes(); // fixture baseline only
    internal void Bind(object candidate, int capacity)
    {
        lock (sync) {
            if (owner != null || closed || writes != 0) fault = true;
            else { owner = candidate; this.capacity = capacity; }
        }
    }
    internal void WriteObserved(object candidate, OutputSubtreeRange origin, ReadOnlySpan<char> value)
    {
        lock (sync) {
            if (!ReferenceEquals(owner, candidate) || closed || draining || origin.Occurrence <= 0 || writes >= capacity)
                fault = true;
            else writes++;
            if (value.Length != 0) pending.AppendHtml(new Segment(this, origin, value.ToString()));
        }
    }
    // These fixture operations use real framework move/copy/clear, never guessed offsets.
    internal void MovePending()
    { lock (sync) { if (closed || draining) fault = true; var target = NewBuffer(); pending.MoveTo(target); pending = target; } }
    internal void DiscardPending()
    { lock (sync) { if (closed || draining) fault = true; pending.Clear(); } }
    internal void DuplicatePending()
    { lock (sync) { if (closed || draining) fault = true; var target = NewBuffer(); pending.CopyTo(target); pending.MoveTo(target); pending = target; } }
    private sealed class Segment(OwnedViewBufferOutput sink, OutputSubtreeRange origin, string value) : IHtmlContent
    {
        private bool written;
        public void WriteTo(TextWriter writer, HtmlEncoder htmlEncoder)
        {
            if (!ReferenceEquals(writer, sink.encoder) || !sink.draining || written) sink.fault = true;
            written = true;
            long before = sink.encoder.ByteLength;
            sink.encoder.WriteObserved(sink, origin.Occurrence, value.AsSpan());
            if (sink.length > long.MaxValue - value.Length) { sink.fault = true; return; }
            if (sink.ranges.Count >= sink.capacity) sink.fault = true;
            if (!sink.fault) sink.ranges.Add(origin with { Start = sink.length, Length = value.Length });
            sink.length += value.Length;
            long after = sink.encoder.ByteLength;
            if (!sink.fault && after > before) sink.bytes.Add(new(before, after - before, origin.Occurrence, origin.Page, origin.Site));
        }
    }
    private void Drain()
    {
        if (closed || draining) fault = true;
        draining = true;
        try { pending.WriteTo(encoder, HtmlEncoder.Default); pending.Clear(); }
        catch { fault = true; throw; }
        finally { draining = false; }
    }
    internal void Complete(object candidate)
    {
        lock (sync) {
            if (!ReferenceEquals(owner, candidate) || closed) fault = true;
            Drain(); encoder.Complete(this); closed = true;
        }
    }
    public override void Write(char value) => Write(value.ToString());
    public override void Write(string? value)
    { lock (sync) { fault = true; if (value != null) pending.AppendHtml(value); } }
    public override void Write(char[] buffer, int index, int count) => Write(new string(buffer, index, count));
    public override void Write(ReadOnlySpan<char> value) => Write(value.ToString());
    public override void Flush() { lock (sync) { Drain(); encoder.Flush(); } }
    public override Task FlushAsync() { Flush(); return Task.CompletedTask; }
    protected override void Dispose(bool disposing)
    { if (disposing) lock (sync) { fault = true; closed = true; pending.Clear(); encoder.Dispose(); } base.Dispose(disposing); }
    private sealed class BufferScope : IViewBufferScope
    {
        public ViewBufferValue[] GetPage(int pageSize) => new ViewBufferValue[Math.Max(16, pageSize)];
        public void ReturnSegment(ViewBufferValue[] segment) => Array.Clear(segment);
        public TextWriter CreateWriter(TextWriter writer) => throw new InvalidOperationException("G8_BUFFER_SCOPE_WRITER_UNSUPPORTED");
    }
}
