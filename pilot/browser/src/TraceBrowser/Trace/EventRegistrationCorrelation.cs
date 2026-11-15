namespace Trace.Browser.Trace;

/// <summary>
/// Conservative A1 hook for approved static binding candidates. The V12.6
/// structural locator set lacks a proven handler registration source location,
/// so a single event/selector match cannot become source authority in A1.
/// </summary>
internal static class EventRegistrationCorrelation
{
    internal sealed record Candidate(string EventType, string? DelegatedSelector, bool ApprovedStaticEvidence);

    public static string Classify(string eventType, string? delegatedSelector, IEnumerable<Candidate> candidates)
    {
        if (string.IsNullOrEmpty(eventType)) return "SOURCE_AUTHORITY_UNVERIFIED";
        var matches = 0;
        foreach (var candidate in candidates)
        {
            if (!candidate.ApprovedStaticEvidence ||
                !string.Equals(candidate.EventType, eventType, StringComparison.Ordinal) ||
                !string.Equals(candidate.DelegatedSelector, delegatedSelector, StringComparison.Ordinal)) continue;
            if (++matches > 1) return "STATIC_BINDING_AMBIGUOUS";
        }
        return "SOURCE_AUTHORITY_UNVERIFIED";
    }
}
