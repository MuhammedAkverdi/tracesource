using System.Collections.Immutable;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.G8ResponseSpike;

// An expected snapshot selector is not proof. Only the SAME live native Ticket
// can supply compiler/build/emitter rows; this join never grants host authority.
internal sealed record RazorSourceSelector(string Identifier, string SourceSha256);
internal sealed record RazorSourceObservation(string State, string Code,
    CompiledViewSubject? CompiledView, RazorBuildSubject? Build,
    ImmutableArray<OutputByteRange> ByteRanges, ImmutableArray<OutputSubtreeRange> SourceRanges,
    string? Disposition)
{
    internal string SourceClosure => "UNVERIFIED";
    internal string HostCertificate => "UNVERIFIED";
    internal int ConfirmedClaims => 0;
}

// Host integration entry point for the source document's INITIAL request, not
// for a later click-triggered request. Reuses Ticket and native correlation;
// allocates no session, request, render, page, emitter or candidate identity.
internal sealed class RazorSourceReadLease
{
    readonly CompletedResponseLedger ledger;
    readonly CompletedResponseLedger.Ticket? ticket;
    readonly string trace, parent;
    readonly RazorSourceSelector selector;
    private RazorSourceReadLease(CompletedResponseLedger ledger,
        CompletedResponseLedger.Ticket? ticket, string trace, string parent, RazorSourceSelector selector)
    { this.ledger = ledger; this.ticket = ticket; this.trace = trace; this.parent = parent; this.selector = selector; }

    internal static RazorSourceReadLease Open(CompletedResponseLedger ledger,
        CompletedResponseLedger.Ticket? ticket, string trace, string parent, RazorSourceSelector selector)
        => new(ledger, ticket, trace, parent, selector);

    static RazorSourceObservation Reject(string code) => new("UNVERIFIED", code, null, null, [], [], null);

    internal RazorSourceObservation Read()
    {
        if (selector.Identifier is not { Length: > 0 and <= 1024 } || !selector.Identifier.StartsWith('/') ||
            !selector.Identifier.EndsWith(".cshtml", StringComparison.Ordinal) || selector.Identifier.Contains('\\') ||
            selector.Identifier.Contains(':') || selector.Identifier.Split('/').Skip(1).Any(p => p is "" or "." or "..") ||
            selector.SourceSha256 is not { Length: 64 } || !selector.SourceSha256.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f'))
            return Reject("G8_SOURCE_SELECTOR_INVALID");
        var first = ledger.ReadBoundEmitter(ticket, trace, parent);
        if (first.State != "OBSERVED" || first.Snapshot == null) return Reject(first.Code);
        var selected = first.Builds.Where(b => b.CompiledView.Identifier == selector.Identifier &&
            b.CompiledView.ChecksumAlgorithm.Equals("SHA256", StringComparison.OrdinalIgnoreCase) &&
            string.Equals(b.CompiledView.SourceChecksum, selector.SourceSha256, StringComparison.OrdinalIgnoreCase)).ToArray();
        if (selected.Length == 0) return Reject("G8_SOURCE_COMPILED_VIEW_MISMATCH");
        // Byte-identical pages and a second render never collapse to one owner.
        if (selected.Select(b => (b.Page, b.CompiledView)).Distinct().Count() != 1)
            return Reject("G8_SOURCE_PAGE_AMBIGUOUS");
        if (selected.Any(b => b.Build == null || b.Build.TransactionState != "PROVEN" ||
            b.Build.Sources.Count(s => s.Identifier == selector.Identifier && s.Sha256 == selector.SourceSha256) != 1))
            return Reject("G8_SOURCE_BUILD_TRANSACTION_UNAVAILABLE");
        var compiled = selected[0].CompiledView;
        var build = selected[0].Build!;
        if (selected.Any(b => b.Build!.ImageSha256 != build.ImageSha256)) return Reject("G8_SOURCE_BUILD_IMAGE_MISMATCH");
        var keys = selected.Select(b => (b.Occurrence, b.Page, b.Site)).ToHashSet();
        var bytes = first.Snapshot.ByteRanges.Where(r => keys.Contains((r.Occurrence, r.Page, r.Site))).ToImmutableArray();
        var regions = first.Snapshot.Ranges.Where(r => keys.Contains((r.Occurrence, r.Page, r.Site))).ToImmutableArray();
        if (bytes.IsEmpty || regions.IsEmpty || regions.Any(r => r.Regions.IsEmpty ||
            r.Regions.Any(s => s.FilePath != selector.Identifier || s.AbsoluteIndex < 0 || s.Length <= 0)))
            return Reject("G8_SOURCE_EMITTER_REGION_UNAVAILABLE");
        var helpers = first.Helpers.Where(h => keys.Contains((h.Occurrence, h.Page, h.Site))).ToArray();
        if (helpers.Length != keys.Count || helpers.Select(h => (h.Occurrence, h.Page, h.Site)).Distinct().Count() != keys.Count ||
            helpers.Any(h => h.State != "OBSERVED")) return Reject("G8_SOURCE_HELPER_SET_UNAVAILABLE");
        bool literal = regions.All(r => r.Kind == SourceEmitterKind.Literal) &&
            helpers.All(h => h.TypeBinding == "NO_HELPERS" && h.Executions.Length == 0);
        // Re-read ALL private compiler/source/helper/native lifetimes after the
        // join. Returning a retained observation cannot keep a revoked lease live.
        var final = ledger.ReadBoundEmitter(ticket, trace, parent);
        if (final.State != "OBSERVED" || final.Snapshot == null) return Reject(final.Code);
        if (final.Snapshot.RenderId != first.Snapshot.RenderId ||
            !final.Snapshot.ByteRanges.SequenceEqual(first.Snapshot.ByteRanges) ||
            !final.Snapshot.Ranges.SequenceEqual(first.Snapshot.Ranges) ||
            !final.Builds.Select(b => (b.Occurrence, b.Page, b.Site, b.CompiledView, b.Build?.ImageSha256))
                .SequenceEqual(first.Builds.Select(b => (b.Occurrence, b.Page, b.Site, b.CompiledView, b.Build?.ImageSha256))) ||
            final.Helpers.Where(h => keys.Contains((h.Occurrence, h.Page, h.Site))).Any(h => h.State != "OBSERVED") ||
            !final.Helpers.Select(h => (h.Occurrence, h.Page, h.Site, h.State, h.TypeBinding, h.Executions.Length))
                .SequenceEqual(first.Helpers.Select(h => (h.Occurrence, h.Page, h.Site, h.State, h.TypeBinding, h.Executions.Length))))
            return Reject("G8_SOURCE_LIVE_READ_CHANGED");
        return new("OBSERVED", "G8_SOURCE_SAME_COMPLETED_EMITTER_ONLY", compiled, build, bytes, regions,
            literal ? "LITERAL" : "TRANSFORM");
    }
}
