using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;

namespace Trace.RuntimeWitness.CompilerSpike;

internal sealed record MvcResponseWriteSnapshot(string State, string Code, long SourceByteLength,
    bool Completed, string ProductCapability = "DISABLED", string ParserLineage = "UNVERIFIED");

// An actual managed response write, never a socket/compression/consumed-parser
// receipt. The native receiving owner must later be composed by the host from
// ReceivingRequestRuntime.Owning(the SAME context), not IDs supplied here.
internal sealed class OwnedMvcResponseOutput(OwnedMvcBufferTree tree)
{
    private readonly object sync = new();
    private HttpContext? request;
    private IHttpResponseBodyFeature? body;
    private System.IO.Pipelines.PipeWriter? writer;
    private bool started, completed;
    private long length;
    private string? failure;

    private void Stop(string code) { lock (sync) failure ??= code; }
    internal async Task WriteAsync(HttpContext context, CancellationToken cancellation = default)
    {
        var source = tree.Read();
        lock (sync) {
            if (started) { failure ??= "G8_RESPONSE_REPLAY"; return; }
            started = true;
            if (!tree.Owns(context) || !source.Closed || source.Fault) {
                failure ??= "G8_RESPONSE_SOURCE_OR_REQUEST_UNVERIFIED"; return;
            }
            request = context; body = context.Features.Get<IHttpResponseBodyFeature>();
            writer = body?.Writer;
            if (body == null || writer == null || context.Response.HasStarted || context.RequestAborted.IsCancellationRequested) {
                failure ??= "G8_RESPONSE_BODY_UNAVAILABLE_OR_STARTED"; return;
            }
            length = source.ByteLength;
        }
        byte[] payload = tree.CopyBytes();
        try {
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellation, context.RequestAborted);
            linked.Token.ThrowIfCancellationRequested();
            if (payload.LongLength != length || tree.Read().Fault || !SameBody()) {
                Stop("G8_RESPONSE_BINDING_CHANGED"); return;
            }
            var flush = await writer!.WriteAsync(payload, linked.Token);
            if (flush.IsCanceled || flush.IsCompleted || tree.Read().Fault || !SameBody()) {
                Stop("G8_RESPONSE_WRITE_INCOMPLETE_OR_CHANGED"); return;
            }
            lock (sync) completed = true;
        } catch (OperationCanceledException) { Stop("G8_RESPONSE_WRITE_CANCELLED"); }
        catch { Stop("G8_RESPONSE_WRITE_FAILED"); throw; }
        finally { Array.Clear(payload); }
    }

    private bool SameBody()
    {
        try { return request != null && tree.Owns(request) && !request.RequestAborted.IsCancellationRequested &&
            ReferenceEquals(request.Features.Get<IHttpResponseBodyFeature>(), body) && ReferenceEquals(body?.Writer, writer); }
        catch { return false; }
    }
    internal MvcResponseWriteSnapshot Read()
    {
        bool sourceLive = !tree.Read().Fault;
        lock (sync) {
            if (started && (!sourceLive || request != null && !SameBody())) failure ??= "G8_RESPONSE_BINDING_CHANGED";
            return failure != null ? new("UNVERIFIED", failure, 0, false) : completed ?
                new("OBSERVED", "G8_RESPONSE_MANAGED_WRITE_ONLY", length, true) :
                new("UNVERIFIED", "G8_RESPONSE_WRITE_NOT_COMPLETE", 0, false);
        }
    }
}
