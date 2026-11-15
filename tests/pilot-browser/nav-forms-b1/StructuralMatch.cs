// Only dependency shim: exact SafeTag implementation from CaptureScript.cs:570.
// All audited A2/NAV/CDP classes are linked unchanged from the candidate.
namespace Trace.Browser.Trace;
internal static class StructuralMatch
{
    public static string? SafeTag(string? tag) =>
        tag is not { Length: >= 1 and <= 32 } || tag[0] is < 'a' or > 'z' ||
        tag.Skip(1).Any(character => character is not (>= 'a' and <= 'z' or >= '0' and <= '9' or '-'))
            ? null : tag;
}
