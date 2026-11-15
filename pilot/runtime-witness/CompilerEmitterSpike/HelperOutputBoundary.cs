using System.Reflection;
using Microsoft.AspNetCore.Html;
using Microsoft.AspNetCore.Razor.TagHelpers;

namespace Trace.RuntimeWitness.CompilerSpike;

internal readonly record struct HelperOutputDelta(HelperOutputSlots ChangedSlots, HelperOutputSlots UnknownSlots,
    bool AttributesChanged, bool AttributesUnknown)
{
    internal bool Complete => UnknownSlots == HelperOutputSlots.None && !AttributesUnknown;
}

// A bounded before/after comparison, never an operation trace or host helper
// certificate. Read only exact framework storage: CopyTo/GetContent/WriteTo and
// arbitrary Equals/ToString can execute application code and must not be called.
// Immutable values live only in the private comparison lease and are erased at
// completion. Only change bits/coverage enter the observation.
internal sealed class HelperOutputBoundary : IDisposable
{
    private const int MaxEntries = 1024;
    private const long MaxCharacters = 1_048_576;
    private static readonly BindingFlags Fields = BindingFlags.Instance | BindingFlags.NonPublic;
    private static readonly Type ContentType = typeof(DefaultTagHelperContent);
    private static readonly FieldInfo? Single = Field("_singleContent", typeof(object));
    private static readonly FieldInfo? IsSingle = Field("_isSingleContentSet", typeof(bool));
    private static readonly FieldInfo? Modified = Field("_isModified", typeof(bool));
    private static readonly FieldInfo? HasContent = Field("_hasContent", typeof(bool));
    private static readonly FieldInfo? Buffer = Field("_buffer", typeof(List<object>));
    private static FieldInfo? Field(string name, Type type)
    {
        var field = ContentType.GetField(name, Fields);
        return field?.FieldType == type ? field : null;
    }
    private readonly record struct Value(string? Text, bool Encoded);
    private sealed record Slot(bool Known, bool Modified, bool HasContent, Value[] Values);
    private readonly record struct Attribute(string Name, HtmlAttributeValueStyle Style, object? Value);
    private Slot[]? before;
    private Attribute[]? attributes;
    private bool attributesKnown;
    private HelperOutputBoundary() { }

    internal static HelperOutputBoundary Capture(TagHelperOutput output)
    {
        var boundary = new HelperOutputBoundary();
        boundary.before = ReadSlots(output);
        (boundary.attributesKnown, boundary.attributes) = ReadAttributes(output);
        return boundary;
    }
    private static Slot[] ReadSlots(TagHelperOutput output) =>
        [Read(output.PreElement), Read(output.PreContent), Read(output.Content), Read(output.PostContent), Read(output.PostElement)];
    private static Slot Unknown() => new(false, false, false, []);
    private static Slot Read(TagHelperContent content)
    {
        if (content.GetType() != ContentType || ContentType.Assembly.GetName().Version?.Major != 9 ||
            Single == null || IsSingle == null || Modified == null || HasContent == null || Buffer == null) return Unknown();
        try {
            bool modified = (bool)Modified.GetValue(content)!;
            bool hasContent = (bool)HasContent.GetValue(content)!;
            object?[] entries;
            if ((bool)IsSingle.GetValue(content)!) entries = [Single.GetValue(content)];
            else if (Buffer.GetValue(content) is { } buffer) {
                if (buffer.GetType() != typeof(List<object>)) return Unknown();
                var list = (List<object>)buffer;
                if (list.Count > MaxEntries) return Unknown();
                entries = list.ToArray();
            } else entries = [];
            var values = new Value[entries.Length];
            long characters = 0;
            for (int i = 0; i < entries.Length; i++) {
                var entry = entries[i];
                if (entry == null) values[i] = new(null, false);
                else if (entry.GetType() == typeof(string)) values[i] = new((string)entry, false);
                else if (entry.GetType() == typeof(HtmlString)) values[i] = new(((HtmlString)entry).Value, true);
                else return Unknown(); // mutable/custom IHtmlContent is not evaluated
                characters += values[i].Text?.Length ?? 0;
                if (characters > MaxCharacters) return Unknown();
            }
            return new(true, modified, hasContent, values);
        } catch { return Unknown(); }
    }
    private static (bool, Attribute[]?) ReadAttributes(TagHelperOutput output)
    {
        if (output.Attributes.Count > MaxEntries) return (false, null);
        var values = new Attribute[output.Attributes.Count];
        long characters = 0;
        for (int i = 0; i < values.Length; i++) {
            var attribute = output.Attributes[i];
            if (attribute.GetType() != typeof(TagHelperAttribute)) return (false, null);
            object? value = attribute.Value;
            if (value != null && value.GetType() != typeof(string) && value.GetType() != typeof(bool) &&
                value.GetType() != typeof(int) && value.GetType() != typeof(long) && value.GetType() != typeof(char)) return (false, null);
            characters += attribute.Name.Length + (value is string text ? text.Length : 0);
            if (characters > MaxCharacters) return (false, null);
            values[i] = new(attribute.Name, attribute.ValueStyle, value);
        }
        return (true, values);
    }
    internal HelperOutputDelta Complete(TagHelperOutput output)
    {
        try {
            if (before == null) return new(0, (HelperOutputSlots)31, false, true);
            var after = ReadSlots(output);
            HelperOutputSlots changed = 0, unknown = 0;
            for (int i = 0; i < after.Length; i++) {
                var bit = (HelperOutputSlots)(1 << i);
                if (!before[i].Known || !after[i].Known) unknown |= bit;
                else if (before[i].Modified != after[i].Modified || before[i].HasContent != after[i].HasContent ||
                    !before[i].Values.SequenceEqual(after[i].Values)) changed |= bit;
            }
            var (known, finalAttributes) = ReadAttributes(output);
            bool attributeUnknown = !attributesKnown || !known;
            // Every retained value is an exact immutable framework/primitive
            // type. Equality here cannot dispatch to a custom attribute value.
            bool attributeChanged = !attributeUnknown && !attributes!.SequenceEqual(finalAttributes!);
            return new(changed, unknown, attributeChanged, attributeUnknown);
        } finally { Dispose(); }
    }
    public void Dispose()
    {
        if (before != null) foreach (var slot in before) Array.Clear(slot.Values);
        if (attributes != null) Array.Clear(attributes);
        before = null; attributes = null; attributesKnown = false;
    }
}
