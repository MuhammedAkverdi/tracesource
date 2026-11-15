using System.Diagnostics;
using System.Reflection;
using System.Text;
using System.Text.Json;

namespace Trace.Browser.Trace;

/// <summary>Privacy projection of the product's final view; never evidence authority.</summary>
internal static class BrowserSessionSummary
{
    public const string Schema = "trace.browser.session-summary/1";
    public const string UnknownCode = "UNKNOWN_STOP_CODE";
    private static readonly string[] Depths = ["NONE", "UI", "UI_SOURCE", "CONTROLLER", "SERVICE", "REPOSITORY", "TABLE"];
    private static readonly Lazy<Dictionary<string, HashSet<string>>> Catalog = new(ReadCatalog);

    public static string Serialize(int seq, InteractionOutcome outcome, EvidenceView? view, TraceResult? result, int durationMs)
    {
        var deepest = 0;
        foreach (var card in view?.Cards ?? [])
        {
            if (card.Kind != "node" || card.State != "CONFIRMED") continue;
            var type = card.Type == "UI_ELEMENT" ? "UI" : card.Type;
            deepest = Math.Max(deepest, Array.IndexOf(Depths, type));
        }
        var stop = result is null ? NormalizeStop("UNKNOWN", UnknownCode) : FirstStop(outcome, result);
        // Construct only these fields. Never serialize the outcome, view, result or exception.
        return JsonSerializer.Serialize(new
        {
            schema = Schema,
            seq,
            interactionKind = NormalizeKind(outcome.InteractionKind),
            deepestConfirmedLink = Depths[deepest],
            firstStop = stop,
            durationMs = Math.Max(0, durationMs)
        });
    }

    internal static string NormalizeKind(string? kind) => kind switch
    {
        "click" or "submit" or "change" or "navigate" => kind,
        "key" or "keydown" or "keyup" or "keypress" => "key",
        _ => "other"
    };

    internal sealed record Stop(string engine, string code);

    internal static Stop NormalizeStop(string? engine, string? code)
    {
        if (engine is null || !Catalog.Value.TryGetValue(engine, out var codes)) return new("UNKNOWN", UnknownCode);
        return new(engine, code is not null && codes.Contains(code) ? code : UnknownCode);
    }

    private static Stop? FirstStop(InteractionOutcome outcome, TraceResult result)
    {
        // Same decided facts displayed by InteractionReport; no source, text or timing inference.
        var facts = InteractionReport.Evaluate(outcome);
        if (facts.TemplateBinding != "CONFIRMED") return NormalizeStop("A3", facts.TemplateStatus);
        if (facts.RuntimeHandlerExecution != "CONFIRMED")
            return NormalizeStop("A2", outcome.Execution?.Reasons.FirstOrDefault() ?? InteractionReport.ExecutionUnavailable);
        if (outcome.NetworkCausality?.ConfirmedCount is not > 0) return NormalizeStop("A6", facts.NetworkCausalityStatus);
        if (facts.BrowserCdp != "CONFIRMED") return NormalizeStop("A7", facts.BrowserCdpStatus);
        if (facts.LiveSource != "CONFIRMED") return NormalizeStop("A8", facts.LiveSourceStatus);
        if (result.Level == "TRACE_STOPPED") return NormalizeStop("BACKEND_BINDING", result.StopReason);
        if (result.StaticGraphLevel == "TRACE_STOPPED") return NormalizeStop("BACKEND_BINDING", result.StaticStopReason);
        if (result.Level == "UNVERIFIED") return NormalizeStop("BACKEND_BINDING", result.StopReason);
        return result.Level is "TABLE" or "CONFIRMED" ? null : NormalizeStop("UNKNOWN", UnknownCode);
    }

    private static Dictionary<string, HashSet<string>> ReadCatalog()
    {
        using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("TRACE_BROWSER.session-summary.schema.json")
            ?? throw new InvalidOperationException("SESSION_SUMMARY_SCHEMA_UNAVAILABLE");
        using var schema = JsonDocument.Parse(stream);
        return schema.RootElement.GetProperty("$defs").GetProperty("stop").GetProperty("oneOf").EnumerateArray()
            .ToDictionary(item => item.GetProperty("properties").GetProperty("engine").GetProperty("const").GetString()!,
                item => item.GetProperty("properties").GetProperty("code").GetProperty("enum").EnumerateArray()
                    .Select(code => code.GetString()!).ToHashSet(StringComparer.Ordinal), StringComparer.Ordinal);
    }
}

/// <summary>One persistent, random session outside the customer repo. Logging alone fails open.</summary>
internal sealed class BrowserSessionJournal
{
    private readonly object _gate = new();
    private readonly string _sessionId = Guid.NewGuid().ToString("N");
    private readonly Action<string> _append;
    private int _seq;
    private long _failedWrites;
    internal string SessionId => _sessionId;
    public long FailedWrites => Interlocked.Read(ref _failedWrites);

    internal BrowserSessionJournal(Action<string>? append = null) => _append = append ?? AppendToDisk;

    public void Append(InteractionOutcome outcome, EvidenceView? view, TraceResult? result, long startedTimestamp)
    {
        if (outcome.Status is not (InteractionOutcome.Captured or InteractionOutcome.Observed)) return;
        lock (_gate)
        {
            try
            {
                var duration = Stopwatch.GetElapsedTime(startedTimestamp).TotalMilliseconds;
                var durationMs = (int)Math.Clamp(duration, 0, int.MaxValue);
                _append(BrowserSessionSummary.Serialize(checked(++_seq), outcome, view, result, durationMs) + "\n");
            }
            catch (Exception)
            {
                // Count silently. A path, exception message or decision must never enter this log.
                Interlocked.Increment(ref _failedWrites);
            }
        }
    }

    private void AppendToDisk(string line)
    {
        var root = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (!Path.IsPathFullyQualified(root)) throw new IOException("SESSION_SUMMARY_ROOT_UNAVAILABLE");
        var directory = Path.Combine(root, "TRACE", "pilot", "sessions", _sessionId);
        Directory.CreateDirectory(directory);
        File.AppendAllText(Path.Combine(directory, "interactions.jsonl"), line, new UTF8Encoding(false));
    }
}
