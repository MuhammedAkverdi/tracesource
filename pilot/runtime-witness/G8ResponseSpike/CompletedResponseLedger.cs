using Trace.ReceivingRequestSpike;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.G8ResponseSpike;

internal sealed record CompletedResponseObservation(string State, string Code, long SourceByteLength,
    bool NativeCompleted, string ProductCapability = "DISABLED", string ParserLineage = "UNVERIFIED",
    string SourceClosure = "UNVERIFIED");

internal sealed record CompletedEmitterObservation(string State, string Code, OutputSubtreeSnapshot? Snapshot,
    string HostCertificate = "UNVERIFIED", string ProductCapability = "DISABLED")
{
    internal CompletedHelperObservation[] Helpers { get; init; } = [];
    internal OwnedMvcBufferTree.CompletedBuildObservation[] Builds { get; init; } = [];
}

// A bounded history of a managed response window observed in OnCompleted and
// joined to the SAME native receiver's retained parser request retirement.
// OnCompleted is application-controlled: this does not assert final bytes,
// socket delivery, live source authority, or consumed browser parser input.
// No caller record/ID/snapshot or pooled HttpContext enters a retained read.
internal sealed class CompletedResponseLedger : IDisposable
{
    internal sealed class Ticket { internal Ticket() { } }
    private sealed class Entry
    {
        internal ReceiveRecord Request;
        internal ReceivingMvcSnapshot? Observation;
        internal string? Failure;
        internal int Callbacks;
    }
    private readonly object sync = new();
    private readonly ReceivingRequestRuntime receiver;
    private readonly int capacity;
    private readonly Dictionary<Ticket, Entry> entries = new(ReferenceEqualityComparer.Instance);
    private bool disposed;

    internal CompletedResponseLedger(ReceivingRequestRuntime receiver, int capacity = 256)
    {
        if (capacity < 1 || capacity > 8192) throw new ArgumentOutOfRangeException(nameof(capacity));
        this.receiver = receiver; this.capacity = capacity;
    }

    internal Ticket? Register(ReceivingMvcResponse output)
    {
        var ticket = new Ticket();
        var entry = new Entry();
        lock (sync) {
            if (disposed || entries.Count >= capacity) return null;
            // Pending and failed entries are retained; none can be evicted to
            // free a replay slot while this ledger epoch remains open.
            entries.Add(ticket, entry);
        }
        // Never acquire the live output lock under the ledger lock.
        string? code = output.ObserveCompletion(receiver, snapshot => {
            lock (sync) {
                if (disposed) entry.Failure ??= "G8_COMPLETION_LEDGER_CLOSED";
                if (++entry.Callbacks != 1) entry.Failure ??= "G8_COMPLETION_CALLBACK_REPLAY";
                if (snapshot.State != "OBSERVED" || !snapshot.Completed)
                    entry.Failure ??= snapshot.Code;
                else if (entry.Failure == null) entry.Observation = snapshot;
            }
        }, reason => { lock (sync) entry.Failure ??= reason; }, out var request);
        lock (sync) { entry.Request = request; entry.Failure ??= code; }
        return ticket;
    }

    internal CompletedResponseObservation Read(Ticket? ticket)
    {
        lock (sync) {
            if (ticket == null || !entries.TryGetValue(ticket, out var entry))
                return new("UNVERIFIED", "G8_COMPLETION_TICKET_UNAVAILABLE", 0, false);
            if (disposed) entry.Failure ??= "G8_COMPLETION_LEDGER_CLOSED";
            if (entry.Failure != null) return new("UNVERIFIED", entry.Failure, 0, false);
            if (entry.Request.Request == 0 || entries.Values.Count(e => e.Request.Request == entry.Request.Request) != 1) {
                entry.Failure = "UNVERIFIED_RW_S2_CORRELATION_AXIS_MISMATCH";
                return new("UNVERIFIED", entry.Failure, 0, false);
            }
            var matches = receiver.Snapshot().Where(r => r.Request == entry.Request.Request).ToArray();
            if (matches.Length != 1 || matches[0].Connection != entry.Request.Connection ||
                matches[0].Ordinal != entry.Request.Ordinal || matches[0].State == ReceiveState.Invalid) {
                entry.Failure = "G8_COMPLETION_NATIVE_OWNER_CHANGED";
                return new("UNVERIFIED", entry.Failure, 0, false);
            }
            var native = matches[0];
            if (native.State != ReceiveState.Completed)
                return new("UNVERIFIED", "G8_COMPLETION_NATIVE_PENDING", 0, false);
            if (native.Outcome != 0) {
                entry.Failure = "G8_COMPLETION_NATIVE_REQUEST_FAULT";
                return new("UNVERIFIED", entry.Failure, 0, false);
            }
            if (entry.Callbacks != 1 || entry.Observation == null) {
                entry.Failure = "G8_COMPLETION_OBSERVATION_MISSING";
                return new("UNVERIFIED", entry.Failure, 0, false);
            }
            return new("OBSERVED", "G8_COMPLETION_MANAGED_HISTORY_ONLY", entry.Observation.SourceByteLength, true);
        }
    }

    // Both axes originate in the SAME receiver's native parser occurrence.
    // Trace/parent are consistency selectors, not a root certificate. Callers
    // still need independently trusted browser, process and source authority.
    internal CompletedResponseObservation ReadBound(Ticket? ticket, string trace, string parent)
    {
        lock (sync) {
            if (!Identity(trace, 32) || !Identity(parent, 16))
                return new("UNVERIFIED", "UNVERIFIED_RW_S2_CORRELATION_AXIS_MISMATCH", 0, false);
            var completed = Read(ticket);
            if (completed.State != "OBSERVED") return completed;
            var entry = entries[ticket!];
            var subjects = receiver.Subjects(trace, parent);
            if (subjects.Length != 1 || subjects[0].Replayed || subjects[0].Request !=
                (entry.Request with { State = ReceiveState.Completed, Outcome = 0 }))
                return new("UNVERIFIED", "UNVERIFIED_RW_S2_CORRELATION_AXIS_MISMATCH", 0, false);
            // Recheck native lifetime before the final atomic identity read:
            // a concurrent replay must not arrive between Subjects and return.
            // A mismatched read cannot revoke an independent correct ticket.
            var final = Read(ticket);
            subjects = receiver.Subjects(trace, parent);
            return subjects.Length == 1 && !subjects[0].Replayed && subjects[0].Request ==
                (entry.Request with { State = ReceiveState.Completed, Outcome = 0 }) ? final :
                new("UNVERIFIED", "UNVERIFIED_RW_S2_CORRELATION_AXIS_MISMATCH", 0, false);
        }
    }
    private static bool Identity(string? value, int length) => value != null && value.Length == length &&
        value.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f') && value.Any(c => c != '0');

    internal CompletedEmitterObservation ReadBoundEmitter(Ticket? ticket, string trace, string parent)
    {
        lock (sync) {
            var bound = ReadBound(ticket, trace, parent);
            if (bound.State != "OBSERVED") return new("UNVERIFIED", bound.Code, null);
            var emitter = ReadEmitter(ticket);
            var final = ReadBound(ticket, trace, parent);
            return final.State == "OBSERVED" ? emitter : new("UNVERIFIED", final.Code, null);
        }
    }

    internal CompletedEmitterObservation ReadEmitter(Ticket? ticket)
    {
        lock (sync) {
            var completed = Read(ticket);
            if (completed.State != "OBSERVED") return new("UNVERIFIED", completed.Code, null);
            var history = entries[ticket!].Observation?.EmitterHistory;
            var source = history?.Read();
            if (source == null || source.Fault || !source.Closed || source.ByteLength != completed.SourceByteLength)
                return new("UNVERIFIED", "G8_COMPLETION_EMITTER_LEASE_UNAVAILABLE", null);
            var helpers = history!.ReadHelpers();
            if (helpers == null) return new("UNVERIFIED", "G8_COMPLETION_EMITTER_LEASE_UNAVAILABLE", null);
            var builds = history.ReadBuilds();
            if (builds == null) return new("UNVERIFIED", "G8_COMPLETION_EMITTER_LEASE_UNAVAILABLE", null);
            // Recheck the SAME retained request after the source lease read.
            var final = Read(ticket);
            if (final.State != "OBSERVED" || final.SourceByteLength != source.ByteLength)
                return new("UNVERIFIED", final.Code, null);
            return new("OBSERVED", "G8_COMPLETION_EMITTER_SAME_OWNER_ONLY", source) { Helpers = helpers, Builds = builds };
        }
    }

    public void Dispose()
    {
        lock (sync) {
            disposed = true;
            foreach (var entry in entries.Values) {
                entry.Failure ??= "G8_COMPLETION_LEDGER_CLOSED";
                entry.Observation = null;
            }
        }
    }
}
