using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Trace.Browser.Trace;

internal static class BackendInteractionStatus
{
    public const string Confirmed = "BACKEND_INTERACTION_CONFIRMED";
    public const string NoEffect = "NO_BACKEND_EFFECT_PROVEN";
    public const string Required = "UNVERIFIED_BACKEND_INTERACTION_REQUIRED";
    public const string Ambiguous = "UNVERIFIED_BACKEND_INTERACTION_AMBIGUOUS";
    public const string Mismatch = "UNVERIFIED_BACKEND_CALLSITE_MISMATCH";
}

internal sealed record BackendOperationSelection(string Status, NetworkOperation? Operation = null, NetworkCallsite? Site = null);

/// <summary>Composition only. A trace ID never enters this decision.</summary>
internal static partial class BackendInteractionBinding
{
    public static BackendOperationSelection Select(InteractionOutcome outcome, NetworkCausalitySet? set, bool registryReady)
    {
        var network = outcome.NetworkCausality;
        if (network?.ConfirmedCount is not > 0) return new(BackendInteractionStatus.NoEffect);
        // v1 has one current operation slot. Neither order nor callsite grouping
        // may collapse multiple executions (including unverified competitors).
        if (network.Operations.Count != 1) return new(BackendInteractionStatus.Ambiguous);
        var operation = network.Operations[0];
        if (network.State != "CONFIRMED" || network.InteractionId is null || network.DocumentGeneration is null ||
            operation.Sequence < 1 || operation.OperationId != network.InteractionId + ":" + operation.Sequence ||
            !registryReady || set?.IsReady != true) return new(BackendInteractionStatus.Required);
        var sites = set.Callsites.Where(item => item.Id == operation.CallsiteId).ToArray();
        if (sites.Length > 1) return new(BackendInteractionStatus.Ambiguous);
        if (sites.Length != 1 || sites[0].Support != "SUPPORTED" || sites[0].Method != operation.Method || sites[0].Route != operation.Path)
            return new(BackendInteractionStatus.Mismatch);
        return new(BackendInteractionStatus.Required, operation, sites[0]);
    }

    public static TraceResult Build(JsonElement? slice, InteractionOutcome outcome, NetworkCausalitySet? set, bool registryReady)
    {
        var selected = Select(outcome, set, registryReady);
        if (selected.Operation is null || selected.Site is null) return Stopped(selected.Status);
        try
        {
            if (slice is not { ValueKind: JsonValueKind.Object } body ||
                body.GetProperty("schemaVersion").GetString() != "trace.pilot.backend-interaction/1" ||
                body.GetProperty("snapshotSha256").GetString() != set!.SnapshotSha256 ||
                body.GetProperty("callsiteId").GetString() != selected.Site.Id) return Stopped(BackendInteractionStatus.Mismatch);
            var count = body.GetProperty("matchCount").GetInt32();
            var candidates = body.GetProperty("candidates");
            if (count < 0 || candidates.ValueKind != JsonValueKind.Array || candidates.GetArrayLength() != Math.Min(count, 2))
                return Stopped(BackendInteractionStatus.Required);
            if (count > 1) return Stopped(BackendInteractionStatus.Ambiguous);
            if (count == 0) return Stopped(BackendInteractionStatus.NoEffect);
            var consumer = candidates[0].GetProperty("consumer");
            var graph = candidates[0].GetProperty("graph");
            var anchor = consumer.GetProperty("sourceAnchor");
            var site = selected.Site;
            if (consumer.GetProperty("repoId").GetString() != site.Repository || consumer.GetProperty("httpMethod").GetString() != site.Method ||
                consumer.GetProperty("path").GetString() != site.Route || anchor.GetProperty("file").GetString() != site.Path ||
                anchor.GetProperty("sourceSha256").GetString() != site.FileSha256 || anchor.GetProperty("line").GetInt32() != site.Line ||
                anchor.GetProperty("column").GetInt32() != site.Column || anchor.GetProperty("snapshotSha256").GetString() != set.SnapshotSha256 ||
                anchor.GetProperty("authorityKind").GetString() != "LOCAL_WORKTREE_SNAPSHOT" || anchor.GetProperty("commitHash").ValueKind != JsonValueKind.Null)
                return Stopped(BackendInteractionStatus.Mismatch);
            var key = consumer.GetProperty("evidenceKey").GetString();
            var tail = graph.GetProperty("nodes");
            var tailEdges = graph.GetProperty("edges");
            if (string.IsNullOrEmpty(key) || key.Length > 4096 || tail.ValueKind != JsonValueKind.Array || tail.GetArrayLength() is < 1 or > 19 ||
                tailEdges.ValueKind != JsonValueKind.Array || tailEdges.GetArrayLength() != tail.GetArrayLength() - 1) return Stopped(BackendInteractionStatus.Required);
            var http = tail[0];
            if (http.GetProperty("type").GetString() != "HTTP" || http.GetProperty("evidenceKey").GetString() != key ||
                http.GetProperty("repoId").GetString() != site.Repository || http.GetProperty("method").GetString() != site.Method ||
                http.GetProperty("pathname").GetString() != site.Route || !JsonElement.DeepEquals(http.GetProperty("sourceAnchor"), anchor) ||
                tail.EnumerateArray().Any(item => item.GetProperty("verificationState").GetString() != "CONFIRMED" || item.GetProperty("type").GetString() is "UI_ELEMENT" or "UI_SOURCE") ||
                tailEdges.EnumerateArray().Any(item => item.GetProperty("verificationState").GetString() != "CONFIRMED")) return Stopped(BackendInteractionStatus.Mismatch);
            // The static tail's own outcome is a separate fact from the bridge. It is
            // carried only when consistent with the tail shape; otherwise fail closed.
            if (!StaticOutcome(graph, tail, out var staticLevel, out var staticReason)) return Stopped(BackendInteractionStatus.Required);
            var network = outcome.NetworkCausality!;
            var a7 = outcome.BrowserCdp;
            var a7Rows = a7?.Verifications.Where(item => item.OperationId == selected.Operation.OperationId).ToArray() ?? [];
            var a7Verified = a7 is not null && a7.InteractionId == network.InteractionId && a7.DocumentGeneration == network.DocumentGeneration &&
                a7Rows.Length == 1 && a7Rows[0].CallsiteId == site.Id && a7Rows[0].Status == BrowserCdpStatus.Verified;
            var a8 = outcome.LiveSource;
            var a8Rows = a8?.Claims.Where(item => item.Kind == "A6_OPERATION" && item.ClaimId == selected.Operation.OperationId).ToArray() ?? [];
            // A8 owns a separate document-generation identity, not A6's token.
            var a8Verified = a8 is not null && a8.InteractionId == network.InteractionId && a8.DocumentGeneration is not null &&
                a8.SnapshotSha256 == set.SnapshotSha256 && a8Rows.Length == 1 && a8Rows[0].CallsiteId == site.Id &&
                a8Rows[0].Repository == site.Repository && a8Rows[0].Path == site.Path && a8Rows[0].ContentSha256 == site.FileSha256 && a8Rows[0].Status == LiveSourceStatus.Verified;
            var nodes = new JsonArray
            {
                Card("BACKEND_INTERACTION", "CONFIRMED", BackendInteractionStatus.Confirmed + " | operation=" + selected.Operation.OperationId + " | callsite=" + site.Id + " | consumer=" + key),
                Card("A7_BROWSER_VERIFICATION", a7Verified ? "CONFIRMED" : "UNVERIFIED", a7Verified ? BrowserCdpStatus.Verified : "UNVERIFIED_CURRENT_OPERATION_A7_REQUIRED"),
                Card("A8_LIVE_SOURCE", a8Verified ? "CONFIRMED" : "UNVERIFIED", a8Verified ? LiveSourceStatus.Verified : "UNVERIFIED_CURRENT_CALLSITE_A8_REQUIRED")
            };
            foreach (var node in tail.EnumerateArray()) nodes.Add(JsonNode.Parse(node.GetRawText()));
            var edges = new JsonArray
            {
                Edge("A7_CHECK", a7Verified), Edge("A8_CHECK", a8Verified), Edge("BINDS_STATIC_HTTP_CONSUMER", true)
            };
            foreach (var edge in tailEdges.EnumerateArray()) edges.Add(JsonNode.Parse(edge.GetRawText()));
            // The static tail is proven, but UI/source and A7/A8 are distinct
            // facts. Never present a fully verified integrated green result here.
            return Result("UNVERIFIED", a7Verified && a8Verified ? "UI_SOURCE_AUTHORITY_UNVERIFIED" : "UNVERIFIED_INTEGRATED_A7_A8_REQUIRED",
                nodes, edges, "STATIC BACKEND SOURCE | " + (Js.AsString(Js.Get(graph, "commitLabel")) ?? "snapshot"), staticLevel, staticReason);
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException or FormatException or OverflowException)
        { return Stopped(BackendInteractionStatus.Required); }
    }

    /// <summary>
    /// The static graph schema (TABLE with null reason, or TRACE_STOPPED with a stop
    /// code), tightened to the producer's shape: TABLE only as the terminal node of a
    /// TABLE graph, and HTTP_CONTROLLER_LINK_UNVERIFIED exactly when no controller.
    /// </summary>
    private static bool StaticOutcome(JsonElement graph, JsonElement tail, out string? level, out string? reason)
    {
        level = null; reason = null;
        if (!graph.TryGetProperty("level", out var levelValue) || !graph.TryGetProperty("stopReason", out var reasonValue)) return false;
        var types = tail.EnumerateArray().Select(item => item.GetProperty("type").GetString()).ToArray();
        var tables = types.Count(type => type == "TABLE");
        var controller = types.Contains("CONTROLLER");
        if (levelValue.ValueKind != JsonValueKind.String) return false;
        if (levelValue.GetString() == "TABLE")
        {
            if (reasonValue.ValueKind != JsonValueKind.Null || tables != 1 || types[^1] != "TABLE" || !controller) return false;
            level = "TABLE";
            return true;
        }
        if (levelValue.GetString() != "TRACE_STOPPED" || reasonValue.ValueKind != JsonValueKind.String || tables != 0) return false;
        var code = reasonValue.GetString()!;
        if (code.Length > 128 || !StopCode().IsMatch(code) || controller == (code == HttpControllerLinkUnverified)) return false;
        level = "TRACE_STOPPED";
        reason = code;
        return true;
    }

    private const string HttpControllerLinkUnverified = "HTTP_CONTROLLER_LINK_UNVERIFIED";

    [GeneratedRegex("^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$", RegexOptions.CultureInvariant)]
    private static partial Regex StopCode();

    /// <summary>Operator status line for a stopped static tail; empty otherwise.</summary>
    public static string DescribeStatic(TraceResult result) => result.StaticGraphLevel == "TRACE_STOPPED"
        ? "BACKEND INTERACTION: CONFIRMED | STATIC BACKEND CHAIN: TRACE_STOPPED / " + result.StaticStopReason
        : string.Empty;

    private static JsonObject Card(string type, string state, string name) => new() { ["type"] = type, ["verificationState"] = state, ["name"] = name };
    private static JsonObject Edge(string type, bool verified) => new() { ["type"] = type, ["verificationState"] = verified ? "CONFIRMED" : "UNVERIFIED" };
    public static TraceResult Stopped(string status) => Result("TRACE_STOPPED", status,
        new JsonArray(Card("BACKEND_INTERACTION", "UNVERIFIED", status)), new JsonArray(), "current interaction");
    private static TraceResult Result(string level, string reason, JsonArray nodes, JsonArray edges, string label,
        string? staticGraphLevel = null, string? staticStopReason = null) =>
        TraceResult.FromJson(JsonSerializer.SerializeToElement(new { level, stopReason = reason, nodes, edges, commitLabel = label }),
            staticGraphLevel, staticStopReason);
}
