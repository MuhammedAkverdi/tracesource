using System.Globalization;
using System.Text.Json;

namespace Trace.Browser.Trace;

/// <summary>
/// JavaScript value semantics for the evidence renderer.
///
/// V10 section 11: the portable browser must agree with the DevTools panel on
/// identical evidence slices. The panel is JavaScript, so its template literals
/// coerce a missing property to "undefined" and a null to "null", and its `||`
/// falls through on any falsy value. Reproducing those exact rules here is what
/// makes the golden parity tests meaningful; "nicer" C# behaviour would silently
/// diverge from the authority the operator is shown in Chrome.
/// </summary>
internal static class Js
{
    /// <summary>Reads a property the way JS does: absent yields undefined.</summary>
    public static JsonElement? Get(JsonElement? value, string property)
    {
        if (value is not { ValueKind: JsonValueKind.Object } obj) return null;
        return obj.TryGetProperty(property, out var found) ? found : null;
    }

    /// <summary>`a ?? b`: falls through only on undefined or null.</summary>
    public static JsonElement? Coalesce(JsonElement? a, JsonElement? b) =>
        a is { ValueKind: not JsonValueKind.Null and not JsonValueKind.Undefined } ? a : b;

    /// <summary>`String(value)` for the shapes evidence nodes actually carry.</summary>
    public static string Str(JsonElement? value)
    {
        if (value is not { } element) return "undefined";
        return element.ValueKind switch
        {
            JsonValueKind.Null => "null",
            JsonValueKind.True => "true",
            JsonValueKind.False => "false",
            JsonValueKind.String => element.GetString() ?? "null",
            JsonValueKind.Number => Number(element),
            JsonValueKind.Undefined => "undefined",
            _ => element.GetRawText()
        };
    }

    public static string Str(JsonElement? value, string property) => Str(Get(value, property));

    /// <summary>JS number-to-string, which prints integral doubles without a decimal point.</summary>
    private static string Number(JsonElement element)
    {
        var d = element.GetDouble();
        if (double.IsNaN(d)) return "NaN";
        if (double.IsPositiveInfinity(d)) return "Infinity";
        if (double.IsNegativeInfinity(d)) return "-Infinity";
        if (d == Math.Floor(d) && Math.Abs(d) < 1e21)
        {
            return ((long)d).ToString(CultureInfo.InvariantCulture);
        }
        return d.ToString("R", CultureInfo.InvariantCulture);
    }

    /// <summary>JS truthiness: undefined, null, false, 0, NaN and "" are falsy.</summary>
    public static bool Truthy(JsonElement? value)
    {
        if (value is not { } element) return false;
        return element.ValueKind switch
        {
            JsonValueKind.Undefined or JsonValueKind.Null or JsonValueKind.False => false,
            JsonValueKind.True => true,
            JsonValueKind.String => element.GetString() is { Length: > 0 },
            JsonValueKind.Number => element.GetDouble() is var d && d != 0 && !double.IsNaN(d),
            _ => true
        };
    }

    public static bool IsArray(JsonElement? value) => value is { ValueKind: JsonValueKind.Array };

    public static string? AsString(JsonElement? value) =>
        value is { ValueKind: JsonValueKind.String } element ? element.GetString() : null;

    /// <summary>`a.substring(0, 8) + '...' + a.substring(a.length - 8)`, empty for falsy input.</summary>
    public static string Truncate(string? id)
    {
        if (string.IsNullOrEmpty(id)) return string.Empty;
        var head = id.Length <= 8 ? id : id[..8];
        var tail = id.Length <= 8 ? id : id[^8..];
        return head + "..." + tail;
    }

    /// <summary>Truncate applied to a possibly absent JSON property, matching `truncate(node.traceId)`.</summary>
    public static string TruncateValue(JsonElement? value) => Truncate(AsString(value));
}
