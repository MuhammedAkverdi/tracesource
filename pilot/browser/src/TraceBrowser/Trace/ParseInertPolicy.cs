using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

/// <summary>Source-AST projection, bound to the same pinned snapshot as A3.</summary>
internal sealed record ParseInertPolicy(string Json, string Sha256, string SnapshotSha256)
{
    public const int MaxBytes = 4 * 1024 * 1024;
    public const string Path = "/__trace/parse-inert-policy";
    private static readonly Regex Hex = new("^[a-f0-9]{64}$", RegexOptions.CultureInvariant);
    private static bool Keys(JsonElement element, params string[] keys) => element.ValueKind == JsonValueKind.Object &&
        element.EnumerateObject().Select(p => p.Name).OrderBy(n => n, StringComparer.Ordinal).SequenceEqual(keys.OrderBy(n => n, StringComparer.Ordinal));
    internal static ParseInertPolicy? Parse(JsonElement root, string? snapshot)
    {
        try
        {
            if (!Keys(root, "state", "schemaVersion", "policy", "policySha256") || root.GetProperty("state").GetString() != "READY" ||
                root.GetProperty("schemaVersion").GetString() != "trace.pilot.parse-inert-policy/1") return null;
            var policy = root.GetProperty("policy");
            if (!Keys(policy, "snapshotSha256", "shadow", "inline", "external")) return null;
            var json = policy.GetRawText();
            var hash = root.GetProperty("policySha256").GetString();
            if (json.Length > MaxBytes || hash is null || !Hex.IsMatch(hash) ||
                hash != Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(json))) ||
                policy.GetProperty("snapshotSha256").GetString() != snapshot || snapshot is null || !Hex.IsMatch(snapshot)) return null;
            var inline = policy.GetProperty("inline");
            var external = policy.GetProperty("external");
            if (policy.GetProperty("shadow").ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return null;
            if (inline.GetArrayLength() > 20000 || external.GetArrayLength() > 512) return null;
            var hashes = new HashSet<string>(StringComparer.Ordinal);
            foreach (var item in inline.EnumerateArray())
            {
                if (!Keys(item, "hash", "jquery", "names") || !Hex.IsMatch(item.GetProperty("hash").GetString() ?? "") || !hashes.Add(item.GetProperty("hash").GetString()!)) return null;
                if (item.GetProperty("jquery").ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return null;
                var names = item.GetProperty("names");
                if (names.GetArrayLength() > 4096 || names.EnumerateArray().Any(n => !Regex.IsMatch(n.GetString() ?? "", "^[A-Za-z_$][A-Za-z0-9_$]{0,127}$", RegexOptions.CultureInvariant))) return null;
            }
            var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in external.EnumerateArray())
            {
                if (!Keys(item, "path", "hash", "profile")) return null;
                var path = item.GetProperty("path").GetString() ?? "";
                if (!Regex.IsMatch(path, "^[A-Za-z0-9_~-][A-Za-z0-9._~/-]*$", RegexOptions.CultureInvariant) ||
                    path.Split('/').Any(p => p is "" or "." or "..") || !paths.Add(path) ||
                    !Hex.IsMatch(item.GetProperty("hash").GetString() ?? "") ||
                    item.GetProperty("profile").GetString() is not ("PARSE_INERT" or "JQUERY_371_TRANSIENT")) return null;
            }
            return new ParseInertPolicy(json, hash, snapshot);
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException or KeyNotFoundException) { return null; }
    }

    internal string InstallationScript() => "globalThis.__traceEventRegistryV2?.executionM2(" + JsonSerializer.Serialize(Json) + "," +
        JsonSerializer.Serialize(Sha256) + "," + JsonSerializer.Serialize(HostCapability.Current.Mac("m2|" + Sha256)) + ");";

    internal static async Task<string?> InstallAsync(CoreWebView2 core, ParseInertPolicy policy)
    {
        try { return await core.AddScriptToExecuteOnDocumentCreatedAsync(policy.InstallationScript()); }
        catch (Exception e) when (e is System.Runtime.InteropServices.COMException or InvalidOperationException) { return null; }
    }
}
