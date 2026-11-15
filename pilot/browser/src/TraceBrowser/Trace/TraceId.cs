using System.Text.RegularExpressions;

namespace Trace.Browser.Trace;

/// <summary>
/// The only trace id grammar TRACE accepts: 64 lowercase hex characters.
/// V10 section 8 is explicit that no other format may be silently accepted, so
/// there is deliberately no trimming, no case folding and no normalisation here.
/// </summary>
internal static partial class TraceId
{
    [GeneratedRegex("^[a-f0-9]{64}$", RegexOptions.CultureInvariant)]
    private static partial Regex Pattern();

    public static bool IsValid(string? value) => value is not null && Pattern().IsMatch(value);
}
