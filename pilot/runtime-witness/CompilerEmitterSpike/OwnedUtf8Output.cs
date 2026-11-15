using System.Text;

namespace Trace.RuntimeWitness.CompilerSpike;

// A closed managed sink profile, not an HTTP response or parser certificate.
// Payload stays in the writer's private transient memory. Snapshots contain only offsets.
internal sealed class OwnedUtf8Output : TextWriter
{
    private readonly object sync = new();
    private readonly MemoryStream bytes = new();
    private readonly StreamWriter encoder;
    private object? owner;
    private bool closed, pendingHigh;
    private long pendingOccurrence;
    private bool fault;
    internal OwnedUtf8Output()
    {
        encoder = new StreamWriter(bytes, new UTF8Encoding(false, false), 1024, leaveOpen: true) { AutoFlush = true };
    }
    public override Encoding Encoding => encoder.Encoding;
    internal bool Fault { get { lock (sync) return fault; } }
    internal long ByteLength { get { lock (sync) return bytes.Length; } }
    internal byte[] CopyBytes() { lock (sync) return bytes.ToArray(); }
    internal void Bind(object candidate)
    {
        lock (sync) {
            if (owner != null || closed || bytes.Length != 0 || pendingHigh) fault = true;
            else owner = candidate;
        }
    }
    internal void WriteObserved(object candidate, long occurrence, ReadOnlySpan<char> value)
    {
        lock (sync) {
            if (!ReferenceEquals(owner, candidate) || closed || occurrence <= 0) fault = true;
            foreach (char ch in value) {
                if (pendingHigh) {
                    if (pendingOccurrence != occurrence || !char.IsLowSurrogate(ch)) fault = true;
                    pendingHigh = false;
                    if (char.IsLowSurrogate(ch)) continue;
                }
                if (char.IsHighSurrogate(ch)) { pendingHigh = true; pendingOccurrence = occurrence; }
                else if (char.IsLowSurrogate(ch)) fault = true;
            }
            // The actual framework encoder performs conversion. No byte-count estimate.
            encoder.Write(value);
        }
    }
    internal void Complete(object candidate)
    {
        lock (sync) {
            if (!ReferenceEquals(owner, candidate) || closed || pendingHigh) fault = true;
            try { encoder.Flush(); } catch (ObjectDisposedException) { fault = true; }
            pendingHigh = false; closed = true;
        }
    }
    public override void Write(char value) => Write(value.ToString());
    public override void Write(string? value)
    {
        lock (sync) { fault = true; encoder.Write(value); }
    }
    public override void Write(char[] buffer, int index, int count) => Write(buffer.AsSpan(index, count));
    public override void Write(ReadOnlySpan<char> value)
    {
        lock (sync) { fault = true; encoder.Write(value); }
    }
    public override void Flush()
    {
        lock (sync) {
            if (pendingHigh) fault = true;
            encoder.Flush(); pendingHigh = false;
        }
    }
    public override Task FlushAsync() { Flush(); return Task.CompletedTask; }
    protected override void Dispose(bool disposing)
    {
        if (disposing) lock (sync) { fault = true; encoder.Dispose(); closed = true; }
        base.Dispose(disposing);
    }
}
