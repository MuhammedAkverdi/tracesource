using System.IO.Pipelines;

namespace Trace.ReceivingRequestSpike;

// Observes the real, owned SocketConnection output. No payload/header bytes are
// copied or retained: only revisions, successful flushes and a terminal framing
// predicate survive Advance. It never supplies application response features.
internal sealed class ReceivingResponseCompletion(PipeWriter inner,Func<ulong> request) : PipeWriter
{
    readonly object sync=new();
    Memory<byte> memory;
    ulong revision,flushedRevision,flushedRequest;
    bool terminalChunk,flushed;
    internal readonly record struct Receipt(ulong Request,ulong Revision,bool TerminalChunk);
    internal Receipt? Read(ulong owner)
    {
        lock(sync) return flushed&&owner!=0&&flushedRequest==owner&&flushedRevision==revision?
            new(owner,revision,terminalChunk):null;
    }
    public override Memory<byte> GetMemory(int sizeHint=0) {memory=inner.GetMemory(sizeHint);return memory;}
    public override Span<byte> GetSpan(int sizeHint=0)=>GetMemory(sizeHint).Span;
    public override void Advance(int bytes)
    {
        lock(sync) {
            if(bytes<0||bytes>memory.Length)throw new ArgumentOutOfRangeException(nameof(bytes));
            if(bytes!=0) {revision++;terminalChunk=memory.Span[..bytes].EndsWith("0\r\n\r\n"u8);}
            // Kestrel can commit several slices of the same reserved segment.
            // Keep the uncommitted suffix, including across Advance(0), just
            // as the underlying PipeWriter does. Observation must not reject
            // a write accepted by the actual socket output.
            memory=memory[bytes..];
        }
        inner.Advance(bytes);
    }
    public override ValueTask<FlushResult> FlushAsync(CancellationToken token=default)
    {
        ulong owner=request(),version;
        lock(sync) {version=revision;flushed=false;}
        var pending=inner.FlushAsync(token);
        if(pending.IsCompletedSuccessfully) {
            var result=pending.Result;Observe(owner,version,result);return new(result);
        }
        return Await(pending,owner,version);
    }
    async ValueTask<FlushResult> Await(ValueTask<FlushResult> pending,ulong owner,ulong version)
    {
        var result=await pending.ConfigureAwait(false);Observe(owner,version,result);return result;
    }
    void Observe(ulong owner,ulong version,FlushResult result)
    {
        lock(sync) {
            if(owner!=0&&version==revision&&!result.IsCanceled&&!result.IsCompleted) {
                flushedRequest=owner;flushedRevision=version;flushed=true;
            }
        }
    }
    public override void CancelPendingFlush()=>inner.CancelPendingFlush();
    public override void Complete(Exception? error=null) {lock(sync)flushed=false;inner.Complete(error);}
    public override ValueTask CompleteAsync(Exception? error=null) {lock(sync)flushed=false;return inner.CompleteAsync(error);}
    public override bool CanGetUnflushedBytes=>inner.CanGetUnflushedBytes;
    public override long UnflushedBytes=>inner.UnflushedBytes;
}
