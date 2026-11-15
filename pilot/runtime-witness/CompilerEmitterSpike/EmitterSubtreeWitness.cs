using System.Collections.Immutable;
using Microsoft.AspNetCore.Razor.Language;

namespace Trace.RuntimeWitness.CompilerSpike;

internal sealed record EmitterSubtreeObservation(long Render, long Occurrence, long Page, int Site,
    CompiledViewSubject View, ImmutableArray<SourceSpan> Regions,
    ImmutableArray<HelperExecution> Executions, ImmutableArray<OutputSubtreeRange> Ranges,
    string Disposition)
{
    internal string State => "OBSERVED";
    internal string HelperSetState => "COMPLETE";
    internal string SinkProfile { get; init; } = "STRING_WRITER";
    internal string OffsetUnit => SinkProfile == "STRING_WRITER" ? "UTF16_FINAL_STRING_WRITER" : "UTF16_OWNED_UTF8_WRITER";
    internal string? ByteOffsetUnit => SinkProfile is "OWNED_UTF8_ENCODER" or "OWNED_MVC_VIEW_BUFFER_UTF8" ? "MANAGED_UTF8_ENCODER_OUTPUT" : null;
    internal ImmutableArray<OutputByteRange> ByteRanges { get; init; } = [];
    internal string MutationCoverage => Executions.IsEmpty ? "NO_HELPERS" : Executions.All(e => e.OutputDelta.Complete) ?
        "IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY" : "SLOT_FLAGS_AND_OUTPUT_IDENTITIES_ONLY";
    // A complete fixture helper set is not a host-certified parser-node set.
    internal string ProductCapability => "DISABLED";
}
internal sealed record EmitterSubtreeResult(string Code, EmitterSubtreeObservation? Observation);

// Host-internal composition over live producer registries, not supplied JSON,
// snapshots, output resemblance or policy callbacks. This bounded result closes
// fixture source/helper/final-writer/owned-encoder joins only; it has no HTTP/parser/node or
// bank build/request authority and must never be admitted as product CONFIRMED.
internal static class EmitterSubtreeWitness
{
    internal static EmitterSubtreeResult Read(FinalOutputSubtree.Render render, long occurrence)
    {
        var output = render.Read();
        if (output.Fault || !output.Closed) return Reject("G8_SUBTREE_FINAL_SINK_INCOMPLETE");
        if (!render.TryDescribeCompleted(occurrence, out var emitter, out var site, out var view) || view == null)
            return Reject("G8_SUBTREE_COMPILED_ORIGIN_MISSING");
        var helpers = RazorHelperLineage.Read().Where(h => h.Occurrence == occurrence).ToArray();
        ImmutableArray<HelperExecution> executions = [];
        if (site.Kind == SourceEmitterKind.TagHelper) {
            if (helpers.Length != 1) return Reject("G8_SUBTREE_HELPER_SET_AMBIGUOUS");
            var helper = helpers[0];
            if (helper.Fault || !helper.Closed || helper.Page != emitter.Page || helper.Site != site.Id ||
                helper.CompiledView != view || !helper.Regions.SequenceEqual(site.Spans) ||
                helper.Executions.Length != site.Helpers.Length || helper.Executions.Length == 0 ||
                helper.Executions.Any(e => !e.InitStarted || !e.InitCompleted || !e.Started || !e.Completed) ||
                helper.Executions.Select(e => e.Instance).Distinct().Count() != helper.Executions.Length ||
                !helper.Executions.Select(e => e.Ordinal).Order().SequenceEqual(Enumerable.Range(1, helper.Executions.Length)))
                return Reject("G8_SUBTREE_HELPER_SET_INCOMPLETE");
            executions = helper.Executions.ToImmutableArray();
        } else if (helpers.Length != 0 || !site.Helpers.IsEmpty) return Reject("G8_SUBTREE_UNEXPECTED_HELPER");
        var ranges = output.Ranges.Where(r => r.Occurrence == occurrence).ToImmutableArray();
        long end = -1;
        foreach (var range in ranges) {
            if (range.Page != emitter.Page || range.Site != site.Id || range.Kind != site.Kind ||
                !range.Regions.SequenceEqual(site.Spans) || range.Length <= 0 || range.Start < 0 ||
                range.Start > long.MaxValue - range.Length || range.Start + range.Length > output.Length ||
                range.Start < end) return Reject("G8_SUBTREE_OUTPUT_REGION_MISMATCH");
            // Preserve separate actual writes. Never fill gaps occupied by another
            // emitter or select an element using a bounding interval.
            end = range.Start + range.Length;
        }
        long byteEnd = 0;
        var writtenSubjects = output.Ranges.Select(r => (r.Occurrence, r.Page, r.Site)).ToHashSet();
        foreach (var range in output.ByteRanges) {
            if (range.Length <= 0 || range.Start != byteEnd || range.Start > long.MaxValue - range.Length ||
                range.Start + range.Length > output.ByteLength ||
                !writtenSubjects.Contains((range.Occurrence, range.Page, range.Site)))
                return Reject("G8_SUBTREE_BYTE_REGION_MISMATCH");
            byteEnd = range.Start + range.Length;
        }
        if (byteEnd != output.ByteLength) return Reject("G8_SUBTREE_BYTE_REGION_MISMATCH");
        // Revoke on epoch/source closure while composing. No retained snapshot
        // can restore a closed source lease or a reset producer registry.
        var final = render.Read();
        if (final.Fault || !final.Closed || final.RenderId != output.RenderId ||
            !render.TryDescribeCompleted(occurrence, out var live, out var liveSite, out var liveView) ||
            live != emitter || liveView != view || liveSite.Id != site.Id)
            return Reject("G8_SUBTREE_ORIGIN_REVOKED");
        string disposition = ranges.IsEmpty ? "NOT_IN_FINAL_SINK" : site.Kind == SourceEmitterKind.Literal ? "LITERAL" : "TRANSFORM";
        return new("G8_SUBTREE_JOIN_OBSERVED", new(output.RenderId, emitter.Id, emitter.Page, site.Id, view,
            site.Spans, executions, ranges, disposition) {
                SinkProfile = output.SinkProfile,
                ByteRanges = output.ByteRanges.Where(r => r.Occurrence == occurrence).ToImmutableArray()
            });
    }
    private static EmitterSubtreeResult Reject(string code) => new(code, null);
}
