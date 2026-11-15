using System.Text.Json;

namespace Trace.Browser.Trace;

internal sealed record ConfidenceLink(string Kind, string Location, string Symbol, double Confidence, string Reasons,
    string? Method = null, string? Route = null)
{
    public bool Observed => Reasons.Split(", ").Any(r => r is "OBSERVED_IN_BROWSER" or "OBSERVED_REQUEST" or "OBSERVED_REQUEST_RESOLVES_ACTION" or "OBSERVED_FORM_SUBMIT_RESOLVES_OWNER" or "OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION" or "OBSERVED_REQUEST_MISMATCH" or "JOINED_BY_OBSERVED_ROUTE");
}
internal sealed record ConfidenceView(IReadOnlyList<ConfidenceLink> Links, double Confidence)
{
    public IReadOnlyList<IReadOnlyList<ConfidenceLink>> Continuations { get; init; } = Array.Empty<IReadOnlyList<ConfidenceLink>>();
    public bool Mismatch => Links.Any(l => l.Reasons.Contains("OBSERVED_REQUEST_MISMATCH", StringComparison.Ordinal));
    public bool ReviewRequired => Confidence < .90;
    public string Label => ReviewRequired ? "INCELE" : ">=0.90";
    public static string ColorBand(double value) => value >= .90 ? "green" : value >= .65 ? "yellow" : "gray";
    public static ConfidenceView Missing(string reason) => new(new[] { new ConfidenceLink("UNRESOLVED", "—", "—", 0, reason) }, 0);
    public static ConfidenceView Parse(JsonElement json)
    {
        try
        {
            if (json.GetProperty("evidenceClass").GetString() != "STATIC_ESTIMATE") return Missing("TRACE_MAP_SCHEMA_INVALID");
            var links = new List<ConfidenceLink>();
            foreach (var l in json.GetProperty("links").EnumerateArray())
            {
                if (links.Count >= 2000) return Missing("TRACE_MAP_TOO_LARGE");
                var score = l.GetProperty("confidence").GetDouble();
                if (!double.IsFinite(score) || score < 0 || score > 1) return Missing("TRACE_MAP_SCORE_INVALID");
                var file = l.GetProperty("file").GetString() ?? "—";
                var line = l.GetProperty("line");
                links.Add(new(l.GetProperty("kind").GetString() ?? "UNRESOLVED", file + ":" + (line.ValueKind == JsonValueKind.Number ? line.GetInt32().ToString() : "—"),
                    l.GetProperty("symbol").GetString() ?? "—", score,
                    string.Join(", ", l.GetProperty("reasons").EnumerateArray().Select(r => r.GetString())),
                    l.TryGetProperty("method", out var method) ? method.GetString() : null,
                    l.TryGetProperty("route", out var route) ? route.GetString() : null));
            }
            var chain = json.GetProperty("chainConfidence").GetDouble();
            if (!double.IsFinite(chain) || chain < 0 || chain > 1 || links.Count == 0) return Missing("TRACE_MAP_SCORE_INVALID");
            var continuations = new List<IReadOnlyList<ConfidenceLink>>();
            if (json.TryGetProperty("continuations", out var tails))
            {
                if (tails.GetArrayLength() > 1000) return Missing("TRACE_MAP_TOO_LARGE");
                foreach (var tail in tails.EnumerateArray())
                {
                    using var wrapper = JsonDocument.Parse(JsonSerializer.Serialize(new { evidenceClass = "STATIC_ESTIMATE", chainConfidence = 1, links = tail }));
                    var parsed = Parse(wrapper.RootElement);
                    if (parsed.Links[0].Kind == "WEB_ACTION") continuations.Add(parsed.Links);
                }
            }
            return new(links, Math.Min(chain, links.Min(l => l.Confidence))) { Continuations = continuations };
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException or FormatException or OverflowException)
        { return Missing("TRACE_MAP_SCHEMA_INVALID"); }
    }
}
