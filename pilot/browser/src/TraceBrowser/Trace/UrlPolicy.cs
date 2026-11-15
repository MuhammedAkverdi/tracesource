namespace Trace.Browser.Trace;

/// <summary>Why an address was refused, for the operator-facing status line.</summary>
internal enum UrlDecision
{
    Allowed,
    BlockedScheme,
    Malformed
}

internal readonly record struct UrlCheck(UrlDecision Decision, string? Url, string? Reason)
{
    public bool IsAllowed => Decision == UrlDecision.Allowed;
}

/// <summary>
/// V10 section 13: the address bar accepts http and https only. file, javascript,
/// data, chrome and edge are refused rather than rewritten, because a scheme the
/// operator did not intend is exactly how a local-file or script-injection step
/// sneaks into a bank session. about:blank stays available for internal use only
/// and is not reachable by typing.
/// </summary>
internal static class UrlPolicy
{
    public const string Blank = "about:blank";

    private static readonly string[] BlockedSchemes =
    [
        "file", "javascript", "data", "chrome", "edge", "about", "view-source",
        "blob", "ws", "wss", "ftp", "mailto", "vbscript", "chrome-extension", "ms-appx"
    ];

    /// <summary>
    /// Resolves what the operator typed. A bare host is treated as https, which
    /// upgrades rather than downgrades; it never silently becomes a file path.
    /// </summary>
    public static UrlCheck Check(string? input)
    {
        var text = input?.Trim();
        if (string.IsNullOrEmpty(text))
        {
            return new UrlCheck(UrlDecision.Malformed, null, "ADDRESS_EMPTY");
        }

        // An explicit scheme is honoured or refused; it is never coerced.
        var separator = text.IndexOf(':');
        if (separator > 0)
        {
            var scheme = text[..separator].ToLowerInvariant();
            if (scheme is "http" or "https")
            {
                return Parse(text);
            }

            if (BlockedSchemes.Contains(scheme) || !IsBareHostPort(text, separator))
            {
                return new UrlCheck(UrlDecision.BlockedScheme, null, "BLOCKED_SCHEME_" + scheme.ToUpperInvariant());
            }
        }

        return Parse("https://" + text);
    }

    /// <summary>Distinguishes `example.com:8080/x` from a real scheme prefix.</summary>
    private static bool IsBareHostPort(string text, int separator)
    {
        var after = text[(separator + 1)..];
        var digits = after.TakeWhile(char.IsAsciiDigit).Count();
        return digits > 0 && (digits == after.Length || after[digits] == '/');
    }

    private static UrlCheck Parse(string candidate)
    {
        if (!Uri.TryCreate(candidate, UriKind.Absolute, out var uri))
        {
            return new UrlCheck(UrlDecision.Malformed, null, "ADDRESS_INVALID");
        }

        if (uri.Scheme is not ("http" or "https"))
        {
            return new UrlCheck(UrlDecision.BlockedScheme, null, "BLOCKED_SCHEME_" + uri.Scheme.ToUpperInvariant());
        }

        if (string.IsNullOrEmpty(uri.Host))
        {
            return new UrlCheck(UrlDecision.Malformed, null, "ADDRESS_INVALID");
        }

        return new UrlCheck(UrlDecision.Allowed, uri.AbsoluteUri, null);
    }

    /// <summary>
    /// Applies to navigations the page itself starts, not just typed ones. The
    /// internal blank page is permitted; nothing else outside http/https is.
    /// </summary>
    public static bool IsNavigationAllowed(string? url)
    {
        if (string.IsNullOrEmpty(url)) return false;
        if (string.Equals(url, Blank, StringComparison.OrdinalIgnoreCase)) return true;
        return Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https";
    }
}
