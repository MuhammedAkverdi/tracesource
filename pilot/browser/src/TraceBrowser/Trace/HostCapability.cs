using System.Security.Cryptography;
using System.Text;

namespace Trace.Browser.Trace;

/// <summary>
/// V12.7-A2 FIX1: the private host capability of this TRACE Browser process.
///
/// 32 random bytes, generated once per process and held in memory only. They are
/// injected into the document-start script before any page script runs, where
/// only the TRACE closure can use them (never through a window property, DOM
/// attribute, public API or message). Host control calls to that closure carry an
/// HMAC over this capability; the closure's acknowledgement carries one back, so
/// the host knows it reached the genuine document-start closure and not page code.
/// Never logged, persisted, reported or sent anywhere.
/// </summary>
internal sealed class HostCapability
{
    public const string Placeholder = "@@TRACE_HOST_CAPABILITY@@";

    private readonly byte[] _key;

    private HostCapability(byte[] key) => _key = key;

    /// <summary>The capability of this process.</summary>
    public static HostCapability Current { get; } = new(RandomNumberGenerator.GetBytes(32));

    /// <summary>A separate capability, for offline tests of the validator only.</summary>
    public static HostCapability CreateForTest() => new(RandomNumberGenerator.GetBytes(32));

    /// <summary>Returns the document-start script with the capability injected, or null if the script has no single placeholder.</summary>
    public string? InjectInto(string script)
    {
        var first = script.IndexOf(Placeholder, StringComparison.Ordinal);
        if (first < 0 || script.IndexOf(Placeholder, first + Placeholder.Length, StringComparison.Ordinal) >= 0) return null;
        return string.Concat(script.AsSpan(0, first), Convert.ToHexStringLower(_key), script.AsSpan(first + Placeholder.Length));
    }

    /// <summary>Lower-case hex HMAC-SHA-256 of a printable-ASCII message.</summary>
    public string Mac(string message)
    {
        if (message.Length > 1024 || message.Any(character => character is < ' ' or > '~'))
            throw new ArgumentException("message must be bounded printable ASCII", nameof(message));
        return Convert.ToHexStringLower(HMACSHA256.HashData(_key, Encoding.ASCII.GetBytes(message)));
    }

    public bool Verify(string message, string? mac)
    {
        if (mac is not { Length: 64 } || message.Length > 1024 || message.Any(character => character is < ' ' or > '~')) return false;
        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(Mac(message)), Encoding.ASCII.GetBytes(mac));
    }

    /// <summary>Test oracle only: does this text contain the capability in any common encoding?</summary>
    internal bool AppearsIn(string text) =>
        text.Contains(Convert.ToHexStringLower(_key), StringComparison.OrdinalIgnoreCase) ||
        text.Contains(Convert.ToBase64String(_key), StringComparison.Ordinal);

    public static string RandomHex(int bytes) => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(bytes));
}
