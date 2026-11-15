using Microsoft.AspNetCore.Http;
using Trace.ReceivingRequestSpike;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.G8ResponseSpike;

internal sealed record ReceivingMvcSnapshot(string State, string Code, long SourceByteLength,
    bool Completed, string ProductCapability = "DISABLED", string ParserLineage = "UNVERIFIED")
{
    internal OwnedMvcBufferTree.EmitterHistory? EmitterHistory { get; init; }
}

// Composes the existing native receiver with the SAME actual MVC request. No
// request ID, certificate flag, or caller-provided authority enters this seam.
// The result is still a managed body write, not wire delivery or browser parsing.
internal sealed class ReceivingMvcResponse
{
    private readonly object sync = new();
    private readonly ReceivingRequestRuntime receiver;
    private readonly HttpContext context;
    private readonly OwnedMvcResponseOutput output;
    private readonly OwnedMvcBufferTree tree;
    private readonly ulong owner;
    private readonly Http1ResponseWindow? response;
    private bool started;
    private long completedLength;
    private string? failure;
    private Action<string>? revokeCompletion;

    // Only this live producer installs the actual application completion callback.
    // The callback is an observation fence, not a certified final socket fence.
    internal string? ObserveCompletion(ReceivingRequestRuntime expectedReceiver,
        Action<ReceivingMvcSnapshot> observe, Action<string> revoke, out ReceiveRecord record)
    {
        record = default;
        lock (sync) {
            // A foreign ledger cannot revoke an independently owned observer.
            if (!ReferenceEquals(receiver, expectedReceiver)) return "G8_COMPLETION_OWNER_UNAVAILABLE";
            if (revokeCompletion != null) {
                failure ??= "G8_COMPLETION_REGISTRATION_REPLAY";
                revokeCompletion("G8_COMPLETION_REGISTRATION_REPLAY");
                return "G8_COMPLETION_REGISTRATION_REPLAY";
            }
            if (failure != null || !Live())
                return "G8_COMPLETION_OWNER_UNAVAILABLE";
            var matches = receiver.Snapshot().Where(r => r.Request == owner).ToArray();
            if (matches.Length != 1 || matches[0].State != ReceiveState.Processing || started)
                return "G8_COMPLETION_REGISTRATION_TOO_LATE";
            record = matches[0];
            revokeCompletion = revoke;
            try {
                context.Response.OnCompleted(() => {
                    observe(Read());
                    return Task.CompletedTask;
                });
                return null;
            } catch {
                failure ??= "G8_COMPLETION_CALLBACK_UNAVAILABLE";
                revoke(failure);
                return failure;
            }
        }
    }

    internal ReceivingMvcResponse(ReceivingRequestRuntime receiver, HttpContext context, OwnedMvcBufferTree tree)
    {
        this.receiver = receiver; this.context = context; this.tree = tree;
        output = new OwnedMvcResponseOutput(tree);
        owner = receiver.Owning(context);
        if (owner == 0 || !tree.Owns(context)) failure = "G8_NATIVE_RECEIVING_OWNER_MISSING";
        else if (tree.Read().Closed) failure = "G8_NATIVE_RECEIVING_RENDER_ALREADY_CLOSED";
        else {
            response = new Http1ResponseWindow(context);
            failure = response.Check(0);
        }
    }

    private bool Live() => owner != 0 && tree.Owns(context) && receiver.Owning(context) == owner;
    private void Stop(string code) { lock (sync) failure ??= code; }

    internal async Task WriteAsync(CancellationToken cancellation = default)
    {
        lock (sync) {
            if (started) { failure ??= "G8_NATIVE_RECEIVING_WRITE_REPLAY"; return; }
            started = true;
            if (failure != null) return;
            if (!Live()) { failure = "G8_NATIVE_RECEIVING_OWNER_CHANGED"; return; }
            failure = response!.Check(0, tree.Read().ByteLength, requireUnstarted: true);
            if (failure != null) return;
        }
        try {
            await output.WriteAsync(context, cancellation);
            var snapshot = output.Read();
            if (snapshot.State == "OBSERVED") {
                lock (sync) {
                    completedLength = snapshot.SourceByteLength;
                    failure ??= response!.Check(completedLength, completedLength);
                }
            }
        }
        finally { if (!Live()) Stop("G8_NATIVE_RECEIVING_OWNER_CHANGED"); }
    }

    internal ReceivingMvcSnapshot Read()
    {
        lock (sync) {
            if (failure == null && !Live()) failure = "G8_NATIVE_RECEIVING_OWNER_CHANGED";
            if (failure != null) return new("UNVERIFIED", failure, 0, false);
            var snapshot = output.Read();
            if (snapshot.State != "OBSERVED") return new(snapshot.State, snapshot.Code, 0, false);
            failure = response!.Check(completedLength, completedLength);
            if (failure != null) return new("UNVERIFIED", failure, 0, false);
            // Re-read the native epoch/lifetime after the managed source/body read.
            if (!Live()) { failure = "G8_NATIVE_RECEIVING_OWNER_CHANGED"; return new("UNVERIFIED", failure, 0, false); }
            var history = snapshot.Completed ? tree.CaptureEmitterHistory() : null;
            if (!Live()) { failure = "G8_NATIVE_RECEIVING_OWNER_CHANGED"; return new("UNVERIFIED", failure, 0, false); }
            return new("OBSERVED", "G8_NATIVE_RECEIVING_MANAGED_WRITE_ONLY", snapshot.SourceByteLength, snapshot.Completed) {
                EmitterHistory = history
            };
        }
    }
}
