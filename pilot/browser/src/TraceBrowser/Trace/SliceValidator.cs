using System.Text.Json;
using System.Text.RegularExpressions;

namespace Trace.Browser.Trace;

/// <summary>
/// Port of the pilot-slice checks in apps/devtools-extension/background.js.
///
/// The local TRACE server remains the evidence authority; these checks only make
/// the browser reject a slice the extension would also reject. They can turn a
/// result into TRACE_STOPPED and never the other way round (V10 section 11).
/// </summary>
internal static partial class SliceValidator
{
    /// <summary>The V9 extension ingestion limits, unchanged.</summary>
    public const int MaxBytes = 5 * 1024 * 1024;

    public const int MaxMappings = 50000;
    public const int MaxStringLength = 4096;

    public const string SliceSchema = "trace.pilot.interaction-slice/1";
    public const string EvidenceSchema = "trace.real-bank-pilot/1";

    [GeneratedRegex("^[a-f0-9]{64}$", RegexOptions.CultureInvariant)]
    private static partial Regex Sha256Hex();

    /// <summary>
    /// Validates the parsed slice for one queried trace id and returns the embedded
    /// pilot evidence. Throws <see cref="TraceSliceException"/> on any mismatch.
    /// </summary>
    public static JsonElement Validate(JsonElement slice, string traceId, out int matchCount)
    {
        var pilotEvidence = Js.Get(slice, "pilotEvidence");

        if (Js.AsString(Js.Get(slice, "schemaVersion")) != SliceSchema ||
            Js.AsString(Js.Get(slice, "traceId")) != traceId ||
            !Sha256Hex().IsMatch(Js.AsString(Js.Get(slice, "evidenceSha256")) ?? string.Empty) ||
            !TryInt(Js.Get(slice, "matchCount"), out matchCount) || matchCount < 0 ||
            pilotEvidence is not { ValueKind: JsonValueKind.Object } ||
            Js.AsString(Js.Get(pilotEvidence, "schemaVersion")) != EvidenceSchema ||
            Js.Get(pilotEvidence, "bridge") is not { ValueKind: JsonValueKind.Object } bridge ||
            !Js.IsArray(Js.Get(bridge, "bindings")))
        {
            throw new TraceSliceException("MALFORMED_PILOT_INTERACTION");
        }

        var bindings = Js.Get(bridge, "bindings")!.Value;
        var graphs = Js.Get(bridge, "interactionGraphs");
        var graphMode = graphs is not null;

        // Only the queried interaction may come back, and at most the two items
        // needed to distinguish exact from ambiguous.
        var items = graphMode ? graphs : bindings;
        if (!Js.IsArray(items) ||
            items!.Value.GetArrayLength() != Math.Min(matchCount, 2) ||
            (graphMode && bindings.GetArrayLength() != 0))
        {
            throw new TraceSliceException("MALFORMED_PILOT_INTERACTION");
        }

        if (graphMode)
        {
            foreach (var graph in graphs!.Value.EnumerateArray())
            {
                ValidateGraph(graph, traceId);
            }
        }
        else
        {
            foreach (var binding in bindings.EnumerateArray())
            {
                ValidateBinding(binding, traceId);
            }
        }

        return pilotEvidence.Value;
    }

    private static void ValidateGraph(JsonElement graph, string traceId)
    {
        var nodes = Js.Get(graph, "nodes");
        var edges = Js.Get(graph, "edges");

        var level = Js.AsString(Js.Get(graph, "level"));
        var stopReason = Js.Get(graph, "stopReason");
        var validOutcome = level == "TRACE_STOPPED"
            ? stopReason is { ValueKind: JsonValueKind.String } && !string.IsNullOrEmpty(stopReason.Value.GetString())
            : level == "TABLE" && stopReason is { ValueKind: JsonValueKind.Null };
        if (Js.AsString(Js.Get(graph, "traceId")) != traceId ||
            !Sha256Hex().IsMatch(Js.AsString(Js.Get(graph, "buildIdentity")) ?? string.Empty) ||
            !validOutcome ||
            !Js.IsArray(nodes) || !Js.IsArray(edges) ||
            nodes!.Value.GetArrayLength() < 3 || nodes.Value.GetArrayLength() > 21 ||
            edges!.Value.GetArrayLength() != nodes.Value.GetArrayLength() - 1 ||
            Js.AsString(Js.Get(nodes.Value[0], "type")) != "UI_ELEMENT" ||
            Js.AsString(Js.Get(nodes.Value[1], "type")) != "UI_SOURCE" ||
            Js.AsString(Js.Get(nodes.Value[2], "type")) != "HTTP")
        {
            throw new TraceSliceException("MALFORMED_PILOT_GRAPH");
        }

        // A node or edge that is not CONFIRMED rejects the whole graph; it is never
        // rendered as a partially proven chain.
        foreach (var node in nodes.Value.EnumerateArray())
        {
            if (Js.AsString(Js.Get(node, "verificationState")) != "CONFIRMED")
            {
                throw new TraceSliceException("MALFORMED_GRAPH_NODE");
            }
        }

        foreach (var edge in edges.Value.EnumerateArray())
        {
            if (Js.AsString(Js.Get(edge, "verificationState")) != "CONFIRMED")
            {
                throw new TraceSliceException("MALFORMED_GRAPH_EDGE");
            }
        }
    }

    private static void ValidateBinding(JsonElement binding, string traceId)
    {
        var elements = Js.Get(Js.Get(binding, "consumer"), "traceElements");

        if (Js.AsString(Js.Get(binding, "verificationState")) != "CONFIRMED" ||
            !Js.IsArray(elements) ||
            elements!.Value.GetArrayLength() > MaxMappings ||
            !elements.Value.EnumerateArray().Any(element => Js.AsString(Js.Get(element, "traceId")) == traceId))
        {
            throw new TraceSliceException("MALFORMED_PILOT_BINDING");
        }
    }

    /// <summary>
    /// The V9 extension string-length bound, applied to the slice it ingests. This
    /// is a denial-of-service limit, not an evidence rule.
    /// </summary>
    public static void ValidateStringLengths(JsonElement value)
    {
        switch (value.ValueKind)
        {
            case JsonValueKind.String:
                if (value.GetString()!.Length > MaxStringLength)
                {
                    throw new TraceSliceException("EVIDENCE_TOO_LARGE");
                }
                break;
            case JsonValueKind.Array:
                foreach (var item in value.EnumerateArray()) ValidateStringLengths(item);
                break;
            case JsonValueKind.Object:
                foreach (var property in value.EnumerateObject()) ValidateStringLengths(property.Value);
                break;
        }
    }

    private static bool TryInt(JsonElement? value, out int result)
    {
        result = 0;
        return value is { ValueKind: JsonValueKind.Number } element && element.TryGetInt32(out result);
    }
}

/// <summary>A slice the browser refuses to render. Always fails closed.</summary>
internal sealed class TraceSliceException : Exception
{
    public TraceSliceException(string message) : base(message)
    {
    }
}
