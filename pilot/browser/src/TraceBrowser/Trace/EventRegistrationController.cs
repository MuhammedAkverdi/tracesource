using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

/// <summary>
/// A1 document-start registration observer. This is a runtime inventory only;
/// it cannot authorize source. Execution authority is decided by the host from
/// the closure's authenticated messages (<see cref="ExecutionAuthority"/>).
/// </summary>
internal static class EventRegistrationController
{
    private const string ResourceName = "TRACE_BROWSER.event-registry.js";
    private const string NavGrammarResourceName = "TRACE_BROWSER.nav-causality.js";
    private const string NavWitnessResourceName = "TRACE_BROWSER.nav-witness.js";

    // V12.7-A2 FIX1: the private host capability exists only inside the
    // document-start closure; it is never in a page-visible place.
    private static readonly Lazy<string?> Injected = new(() =>
    {
        var registry = ReadResource(ResourceName);
        var grammar = ReadResource(NavGrammarResourceName);
        var witness = NavWitnessScript();
        if (registry is null || grammar is null || witness is null) return null;
        // One document-start registration fixes execution order in every frame.
        // NAV must capture native intrinsics and install private listeners before
        // A2 hooks addEventListener; otherwise TRACE observes its own witness as
        // application handler executions. A7 hashes this exact combined text.
        return grammar + "\n" + witness + "\n" + HostCapability.Current.InjectInto(registry) +
            "\n;globalThis.__traceNavWitness.sealInstallation('" + HostCapability.Current.Mac("nav-install") + "');";
    });

    // V12.7 NAV: the grammar has no capability; the witness carries the same
    // host capability as the A2 closure, so page scripts cannot arm or forge it.
    private static readonly Lazy<string?> NavInjected = new(() =>
    {
        using var stream = typeof(EventRegistrationController).Assembly.GetManifestResourceStream(NavWitnessResourceName);
        if (stream is null) return null;
        using var reader = new StreamReader(stream);
        return HostCapability.Current.InjectInto(reader.ReadToEnd());
    });

    private static string? ReadResource(string name)
    {
        using var stream = typeof(EventRegistrationController).Assembly.GetManifestResourceStream(name);
        if (stream is null) return null;
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    /// <summary>V12.7-A7: the exact document-start text this process installs (host memory only).</summary>
    internal static string? InjectedScript() => Injected.Value;

    /// <summary>V12.7 NAV: the exact capability-injected navigation witness (host memory only).</summary>
    internal static string? NavWitnessScript() => NavInjected.Value;

    public static async Task<bool> InstallAsync(CoreWebView2 core)
    {
        var script = InjectedScript();
        if (script is null) return false;
        try
        {
            // Await the registration before *any* Navigate/NewWindow assignment.
            var id = await core.AddScriptToExecuteOnDocumentCreatedAsync(script);
            if (string.IsNullOrEmpty(id)) return false;
            return true;
        }
        catch (Exception error) when (error is COMException or InvalidOperationException)
        {
            return false;
        }
    }

    /// <summary>Only aggregate structural counts cross into the host UI.</summary>
    public static async Task<EventRegistrySummary> ReadSummaryAsync(CoreWebView2 core)
    {
        const string query = """
            (() => {
              const reasons = new Set();
              let registrations = 0, frames = 0, unverified = false;
              const visit = (win) => {
                if (++frames > 32) { reasons.add('FRAME_LIMIT'); return; }
                try {
                  const state = win.__traceEventRegistryV2?.summary();
                  if (!state) { reasons.add('REGISTRY_MISSING_OR_LATE'); unverified = true; return; }
                  registrations += state.registrationCount;
                  for (const reason of state.reasons) reasons.add(reason);
                  if (state.eventRegistryCompleteness === 'UNVERIFIED') unverified = true;
                  else if (state.eventRegistryCompleteness !== 'COMPLETE') reasons.add('FRAME_REGISTRY_PARTIAL');
                  for (let i = 0; i < win.frames.length; i++) {
                    if (frames >= 32) { reasons.add('FRAME_LIMIT'); break; }
                    try {
                      if (win.frames[i].location.origin !== win.location.origin) {
                        reasons.add('CROSS_ORIGIN_FRAME_UNSUPPORTED'); continue;
                      }
                      visit(win.frames[i]);
                    } catch (_) { reasons.add('CROSS_ORIGIN_FRAME_UNSUPPORTED'); }
                  }
                } catch (_) { reasons.add('FRAME_REGISTRY_UNVERIFIED'); unverified = true; }
              };
              visit(window);
              return { registrations, frames, eventRegistryCompleteness: unverified ? 'UNVERIFIED' : reasons.size ? 'PARTIAL' : 'COMPLETE', reasons: [...reasons].sort() };
            })()
            """;
        try
        {
            var raw = await core.ExecuteScriptAsync(query);
            using var document = JsonDocument.Parse(raw);
            var value = document.RootElement;
            if (value.ValueKind != JsonValueKind.Object) return EventRegistrySummary.Unverified;
            var count = value.GetProperty("registrations").GetInt32();
            var frames = value.GetProperty("frames").GetInt32();
            var state = value.GetProperty("eventRegistryCompleteness").GetString();
            var reasons = value.GetProperty("reasons").EnumerateArray().Select(item => item.GetString() ?? string.Empty)
                .Where(item => item.Length is > 0 and <= 64 && item.All(character => character is >= 'A' and <= 'Z' or >= '0' and <= '9' or '_'))
                .Take(32).ToArray();
            if (count < 0 || count > 32 * 20000 || frames < 1 || frames > 32 || state is not ("COMPLETE" or "PARTIAL" or "UNVERIFIED"))
                return EventRegistrySummary.Unverified;
            return new EventRegistrySummary(count, frames, state, reasons);
        }
        catch (Exception error) when (error is COMException or InvalidOperationException or JsonException or KeyNotFoundException or FormatException)
        {
            return EventRegistrySummary.Unverified;
        }
    }
}

internal sealed record EventRegistrySummary(int Registrations, int Frames, string Completeness, string[] Reasons)
{
    public static readonly EventRegistrySummary Unverified = new(0, 0, "UNVERIFIED", []);
}
