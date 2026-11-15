using System.Text.Json;

namespace Trace.Browser.Trace;

/// <summary>
/// Port of `formatNodeContent` from apps/devtools-extension/panel.js.
///
/// V10 section 10 lists the node types the portable browser must render, and
/// section 11 forbids the browser deciding anything the panel would not. This is a
/// pure formatter: it reads what the evidence slice contains and never supplies a
/// value the slice did not carry.
/// </summary>
internal static class NodeFormatter
{
    public static string Format(JsonElement? node)
    {
        if (node is not { ValueKind: JsonValueKind.Object }) return string.Empty;
        var type = Js.AsString(Js.Get(node, "type"));

        switch (type)
        {
            case "UI_ELEMENT":
                return $"Trace ID: {Js.TruncateValue(Js.Get(node, "traceId"))}";

            case "UI_SOURCE":
                return $"{Js.Str(node, "file")}:{Js.Str(node, "line")}:{Js.Str(node, "column")}";

            case "EXPRESSION":
            case "HOOK":
            case "BACKEND_INTERACTION":
            case "A7_BROWSER_VERIFICATION":
            case "A8_LIVE_SOURCE":
                // The panel renders `node.name` directly, so an absent name renders
                // as the JS coercion of undefined rather than an invented label.
                return Js.Str(node, "name");

            case "HTTP":
                return $"{Js.Str(node, "method")} {Js.Str(node, "pathname")}";

            case "CONTRACT":
                return $"{Js.Str(node, "contractId")}\n{Js.Str(node, "operationSignature")}";

            case "CONTROLLER":
            case "SERVICE":
            case "CALLABLE":
            {
                var name = Js.Get(node, "name");
                var label = Js.Truthy(name) ? Js.Str(name) : Js.Str(node, "identity");
                return $"{Js.Str(node, "file")}:{Js.Str(node, "line")}:{Js.Str(node, "column")}\n{label}";
            }

            case "REPOSITORY":
            {
                var file = Js.Get(node, "file");
                var line = Js.Get(node, "line");
                var column = Js.Get(node, "column");
                return Js.Truthy(file) && Js.Truthy(line) && Js.Truthy(column)
                    ? $"{Js.Str(file)}:{Js.Str(line)}:{Js.Str(column)}\n{Js.Str(node, "identity")}"
                    : Js.Str(node, "identity");
            }

            case "ENTITY":
                // Pilot bridge nodes carry the verified canonical identity as `name`;
                // older evidence carries `className` (panel: `className ?? name`).
                return Js.Str(Js.Coalesce(Js.Get(node, "className"), Js.Get(node, "name")));

            case "TABLE":
            {
                var table = Js.Str(Js.Coalesce(Js.Get(node, "tableName"), Js.Get(node, "name")));
                var schema = Js.Get(node, "schema");
                if (Js.Truthy(schema)) table = $"{Js.Str(schema)}.{table}";
                var catalog = Js.Get(node, "catalog");
                if (Js.Truthy(catalog)) table = $"{Js.Str(catalog)}.{table}";
                return table;
            }

            default:
                return string.Empty;
        }
    }
}
