using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Trace.Browser.Trace;

/// <summary>
/// Runtime locators of server-rendered UI (BANK HOTFIX 010), validated against the
/// same grammar the local TRACE server enforces and re-serialized from allow-listed
/// fields only, so nothing unexpected is ever injected into the page script.
/// </summary>
internal sealed record UiBindingSet(string Json, int Count)
{
    public static readonly UiBindingSet Empty = new("[]", 0);

    /// <summary>
    /// BANK V12.6: the server's static structural locators, re-serialized from
    /// allow-listed fields. Authority stays with the server: the set's SHA-256 was
    /// recomputed over the exact bytes received, and a page-reported match is only
    /// accepted for a locatorId (with the same action and binding) in this set.
    /// </summary>
    public string StaticJson { get; init; } = "[]";

    public int StaticCount { get; init; }

    public string? StaticSetSha256 { get; init; }

    public IReadOnlyDictionary<string, (string Action, string? Binding)> StaticLocators { get; init; } =
        new Dictionary<string, (string Action, string? Binding)>(StringComparer.Ordinal);

    /// <summary>V12.7-A3: the server evidence snapshot this response was answered for (null if absent).</summary>
    public string? SnapshotSha256 { get; init; }
}

internal static partial class UiBindingValidator
{
    public const string Schema = "trace.pilot.ui-bindings/1";
    private const string LocatorSchema = "trace.pilot.runtime-locator/1";
    private const int MaxBindings = 5000;
    private static readonly HashSet<string> AttributeNames = new(StringComparer.Ordinal) { "id", "type", "name", "onclick" };

    [GeneratedRegex("^[a-z][a-z0-9-]{0,31}$")]
    private static partial Regex TagPattern();

    [GeneratedRegex("^[A-Za-z][A-Za-z0-9_:.-]{0,127}$")]
    private static partial Regex IdPattern();

    [GeneratedRegex("^[A-Za-z0-9_.~-]+(?:/[A-Za-z0-9_.~-]+){0,15}$")]
    private static partial Regex PathPattern();

    [GeneratedRegex("^[a-f0-9]{64}$")]
    private static partial Regex Sha256Pattern();

    public static UiBindingSet Parse(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object || Js.AsString(Js.Get(root, "schemaVersion")) != Schema ||
            Js.Get(root, "bindings") is not { ValueKind: JsonValueKind.Array } list || list.GetArrayLength() > MaxBindings)
        {
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }

        var output = new MemoryStream();
        using (var writer = new Utf8JsonWriter(output, new JsonWriterOptions { Encoder = JavaScriptEncoder.Default }))
        {
            writer.WriteStartArray();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var binding in list.EnumerateArray())
            {
                var traceId = Js.AsString(Js.Get(binding, "traceId"));
                if (!TraceId.IsValid(traceId) || !seen.Add(traceId!)) throw new TraceSliceException("MALFORMED_UI_BINDINGS");
                WriteLocator(writer, traceId!, Js.Get(binding, "locator"));
            }
            writer.WriteEndArray();
        }

        var snapshot = Js.AsString(Js.Get(root, "snapshotSha256"));
        var set = new UiBindingSet(Encoding.UTF8.GetString(output.ToArray()), list.GetArrayLength())
        {
            SnapshotSha256 = snapshot is not null && Sha256Pattern().IsMatch(snapshot) ? snapshot : null
        };
        return ParseStatic(root, set);
    }

    // ------------------------------------------------------------------ BANK V12.6

    private const int MaxStaticLocators = 60000;
    private static readonly HashSet<string> StaticActions = new(StringComparer.Ordinal) { "BUTTON", "SUBMIT_INPUT", "BUTTON_INPUT", "LINK", "BOUND_ELEMENT" };
    private static readonly HashSet<string> StaticBindings = new(StringComparer.Ordinal) { "INLINE_ONCLICK", "JQUERY_DIRECT", "JQUERY_DELEGATED", "DOM_DIRECT" };

    [GeneratedRegex("^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$")]
    private static partial Regex NamePattern();

    [GeneratedRegex("^[A-Za-z]{1,16}$")]
    private static partial Regex TypePattern();

    private static bool ExactKeys(JsonElement value, params string[] keys) =>
        value.ValueKind == JsonValueKind.Object &&
        value.EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal)
            .SequenceEqual(keys.OrderBy(name => name, StringComparer.Ordinal));

    private static UiBindingSet ParseStatic(JsonElement root, UiBindingSet set)
    {
        // A server without V12.6 static locators: no structural matching, nothing guessed.
        if (Js.Get(root, "staticLocators") is not { } staticValue) return set;
        var claimed = Js.AsString(Js.Get(root, "staticLocatorSetSha256"));
        if (staticValue.ValueKind != JsonValueKind.Array || staticValue.GetArrayLength() > MaxStaticLocators ||
            claimed is null || !Sha256Pattern().IsMatch(claimed))
        {
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }

        // Receipt: the exact array bytes the server sent hash to the server's claim.
        var actual = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(staticValue.GetRawText()))).ToLowerInvariant();
        if (actual != claimed) throw new TraceSliceException("STATIC_LOCATOR_SET_HASH_MISMATCH");

        var locators = new Dictionary<string, (string Action, string? Binding)>(StringComparer.Ordinal);
        var output = new MemoryStream();
        using (var writer = new Utf8JsonWriter(output, new JsonWriterOptions { Encoder = JavaScriptEncoder.Default }))
        {
            writer.WriteStartArray();
            foreach (var record in staticValue.EnumerateArray())
            {
                if (!ExactKeys(record, "locator", "locatorId")) throw new TraceSliceException("MALFORMED_UI_BINDINGS");
                var locatorId = Js.AsString(Js.Get(record, "locatorId"));
                if (locatorId is null || !Sha256Pattern().IsMatch(locatorId) || locators.ContainsKey(locatorId))
                {
                    throw new TraceSliceException("MALFORMED_UI_BINDINGS");
                }
                var (action, binding) = WriteStaticLocator(writer, locatorId, record.GetProperty("locator"));
                locators[locatorId] = (action, binding);
            }
            writer.WriteEndArray();
        }

        return set with
        {
            StaticJson = Encoding.UTF8.GetString(output.ToArray()),
            StaticCount = locators.Count,
            StaticSetSha256 = claimed,
            StaticLocators = locators
        };
    }

    private static (string Action, string? Binding) WriteStaticLocator(Utf8JsonWriter writer, string locatorId, JsonElement locator)
    {
        if (!ExactKeys(locator, "action", "ancestry", "attributes", "binding", "href", "onclickSha256", "tag"))
        {
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }
        var action = Js.AsString(Js.Get(locator, "action"));
        var tag = Js.AsString(Js.Get(locator, "tag"));
        var bindingValue = locator.GetProperty("binding");
        var binding = bindingValue.ValueKind == JsonValueKind.Null ? null : Js.AsString(bindingValue);
        var hrefValue = locator.GetProperty("href");
        var onclickValue = locator.GetProperty("onclickSha256");
        var onclick = onclickValue.ValueKind == JsonValueKind.Null ? null : Js.AsString(onclickValue);
        if (action is null || !StaticActions.Contains(action) || tag is null || !TagPattern().IsMatch(tag) ||
            (bindingValue.ValueKind != JsonValueKind.Null && (binding is null || !StaticBindings.Contains(binding))) ||
            hrefValue.ValueKind is not (JsonValueKind.True or JsonValueKind.False) ||
            (onclickValue.ValueKind != JsonValueKind.Null && (onclick is null || !Sha256Pattern().IsMatch(onclick))) ||
            (binding == "INLINE_ONCLICK") != (onclick is not null) ||
            (action == "BOUND_ELEMENT" && binding is null) ||
            (action == "LINK") != (hrefValue.ValueKind == JsonValueKind.True) ||
            (action == "LINK" && tag != "a") || (action == "BUTTON" && tag != "button") ||
            (action is "SUBMIT_INPUT" or "BUTTON_INPUT" && tag != "input"))
        {
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }

        if (locator.GetProperty("attributes") is not { ValueKind: JsonValueKind.Object } attributes)
        {
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }
        var attributeValues = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var attribute in attributes.EnumerateObject())
        {
            var text = attribute.Value.ValueKind == JsonValueKind.String ? attribute.Value.GetString() : null;
            var valid = text is not null && attribute.Name switch
            {
                "id" => IdPattern().IsMatch(text),
                "name" => NamePattern().IsMatch(text),
                "type" => TypePattern().IsMatch(text),
                _ => false
            };
            if (!valid) throw new TraceSliceException("MALFORMED_UI_BINDINGS");
            attributeValues[attribute.Name] = text!;
        }
        if (binding is "JQUERY_DIRECT" or "JQUERY_DELEGATED" or "DOM_DIRECT" && !attributeValues.ContainsKey("id"))
        {
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }

        var ancestryValue = locator.GetProperty("ancestry");
        string? anchorId = null;
        string? anchorTag = null;
        var tags = new List<string>();
        if (ancestryValue.ValueKind != JsonValueKind.Null)
        {
            if (!ExactKeys(ancestryValue, "anchorId", "anchorTag", "tags") ||
                (anchorId = Js.AsString(Js.Get(ancestryValue, "anchorId"))) is null || !IdPattern().IsMatch(anchorId) ||
                (anchorTag = Js.AsString(Js.Get(ancestryValue, "anchorTag"))) is null || !TagPattern().IsMatch(anchorTag) ||
                ancestryValue.GetProperty("tags") is not { ValueKind: JsonValueKind.Array } tagList || tagList.GetArrayLength() > 6)
            {
                throw new TraceSliceException("MALFORMED_UI_BINDINGS");
            }
            foreach (var item in tagList.EnumerateArray())
            {
                var ancestorTag = item.ValueKind == JsonValueKind.String ? item.GetString() : null;
                if (ancestorTag is null || !TagPattern().IsMatch(ancestorTag)) throw new TraceSliceException("MALFORMED_UI_BINDINGS");
                tags.Add(ancestorTag);
            }
            if (attributeValues.ContainsKey("id") || attributeValues.ContainsKey("name") || onclick is not null)
            {
                throw new TraceSliceException("MALFORMED_UI_BINDINGS");
            }
        }
        else if (!attributeValues.ContainsKey("id") && !attributeValues.ContainsKey("name") && onclick is null)
        {
            // Nothing discriminating: never matched.
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }

        writer.WriteStartObject();
        writer.WriteString("locatorId", locatorId);
        writer.WritePropertyName("locator");
        writer.WriteStartObject();
        writer.WriteString("tag", tag);
        writer.WriteString("action", action);
        if (binding is null) writer.WriteNull("binding"); else writer.WriteString("binding", binding);
        writer.WriteBoolean("href", action == "LINK");
        if (onclick is null) writer.WriteNull("onclickSha256"); else writer.WriteString("onclickSha256", onclick);
        writer.WritePropertyName("attributes");
        writer.WriteStartObject();
        foreach (var (name, text) in attributeValues) writer.WriteString(name, text);
        writer.WriteEndObject();
        if (anchorId is null)
        {
            writer.WriteNull("ancestry");
        }
        else
        {
            writer.WritePropertyName("ancestry");
            writer.WriteStartObject();
            writer.WriteString("anchorId", anchorId);
            writer.WriteString("anchorTag", anchorTag);
            writer.WritePropertyName("tags");
            writer.WriteStartArray();
            foreach (var ancestorTag in tags) writer.WriteStringValue(ancestorTag);
            writer.WriteEndArray();
            writer.WriteEndObject();
        }
        writer.WriteEndObject();
        writer.WriteEndObject();
        return (action, binding);
    }

    private static void WriteLocator(Utf8JsonWriter writer, string traceId, JsonElement? value)
    {
        if (value is not { ValueKind: JsonValueKind.Object } locator || Js.AsString(Js.Get(locator, "schemaVersion")) != LocatorSchema)
        {
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }

        var kind = Js.AsString(Js.Get(locator, "kind"));
        var tag = Js.AsString(Js.Get(locator, "tag"));
        if (kind is not ("ELEMENT_ID" or "ONCLICK_ATTRIBUTE") || tag is null || !TagPattern().IsMatch(tag) ||
            Js.Get(locator, "attributes") is not { ValueKind: JsonValueKind.Object } attributes ||
            Js.Get(locator, "scripts") is not { ValueKind: JsonValueKind.Array } scripts || scripts.GetArrayLength() > 32)
        {
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }

        var attributeValues = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var attribute in attributes.EnumerateObject())
        {
            if (!AttributeNames.Contains(attribute.Name) || attribute.Value.ValueKind != JsonValueKind.String ||
                attribute.Value.GetString() is not { Length: <= 512 } text || text.Any(char.IsControl))
            {
                throw new TraceSliceException("MALFORMED_UI_BINDINGS");
            }
            attributeValues[attribute.Name] = text;
        }

        var id = Js.AsString(Js.Get(locator, "id"));
        if (kind == "ELEMENT_ID" && (id is null || !IdPattern().IsMatch(id) || !attributeValues.TryGetValue("id", out var idAttribute) || idAttribute != id))
        {
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }
        if (kind == "ONCLICK_ATTRIBUTE" && (!attributeValues.TryGetValue("onclick", out var onclick) || onclick.Length == 0 || attributeValues.ContainsKey("id")))
        {
            throw new TraceSliceException("MALFORMED_UI_BINDINGS");
        }

        writer.WriteStartObject();
        writer.WriteString("traceId", traceId);
        writer.WritePropertyName("locator");
        writer.WriteStartObject();
        writer.WriteString("kind", kind);
        writer.WriteString("tag", tag);
        if (kind == "ELEMENT_ID") writer.WriteString("id", id);
        writer.WritePropertyName("attributes");
        writer.WriteStartObject();
        foreach (var (name, text) in attributeValues) writer.WriteString(name, text);
        writer.WriteEndObject();
        writer.WritePropertyName("scripts");
        writer.WriteStartArray();
        foreach (var script in scripts.EnumerateArray())
        {
            var scriptKind = Js.AsString(Js.Get(script, "kind"));
            var sha = Js.AsString(Js.Get(script, "sha256"));
            if (sha is null || !Sha256Pattern().IsMatch(sha)) throw new TraceSliceException("MALFORMED_UI_BINDINGS");
            writer.WriteStartObject();
            writer.WriteString("kind", scriptKind);
            writer.WriteString("sha256", sha);
            if (scriptKind == "SCRIPT")
            {
                var path = Js.AsString(Js.Get(script, "path"));
                if (path is null || !PathPattern().IsMatch(path) || path.Split('/').Any(part => part is "." or ".."))
                {
                    throw new TraceSliceException("MALFORMED_UI_BINDINGS");
                }
                writer.WriteString("path", path);
            }
            else if (scriptKind != "INLINE_SCRIPT")
            {
                throw new TraceSliceException("MALFORMED_UI_BINDINGS");
            }
            writer.WriteEndObject();
        }
        writer.WriteEndArray();
        writer.WriteEndObject();
        writer.WriteEndObject();
    }
}
