using System.Text.Json;
using System.Text.RegularExpressions;

namespace Trace.Browser.Trace;

internal static class ClickSummary
{
    private static readonly string[] Kinds = ["UI","TAG_HELPER","FORM","HANDLER","ACTION","ENDPOINT","WEB_ACTION","REFIT","API_ACTION","SERVICE","REPOSITORY","DBSET","ENTITY_CONFIG","TABLE","UNRESOLVED"];
    internal static Dictionary<string, int> Counts(ConfidenceView view, JsonElement? evidence, ISet<string> codes)
    {
        var result = new Dictionary<string,int> { ["TIKLAMA_SAYISI"] = 1,
            ["ZINCIR_GE_090"] = view.ReviewRequired ? 0 : 1, ["INCELE"] = view.ReviewRequired ? 1 : 0 };
        var outcome = evidence is {} json && json.TryGetProperty("searchOutcome",out var value) ? value.GetString() : null;
        foreach (var name in new[] {"INDEX_ESLESMESI","SAYFA_ESLESMEDI","COKLU_ADAY","TEK_VAKA","BASARISIZ"})
            result["ARAMA_"+name] = (outcome is "INDEX_ESLESMESI" or "SAYFA_ESLESMEDI" or "COKLU_ADAY" or "TEK_VAKA" ? outcome : "BASARISIZ") == name ? 1 : 0;
        var reasons = view.Links.SelectMany(l=>l.Reasons.Split(", ")).ToHashSet(StringComparer.Ordinal);
        foreach (var name in new[] {"OBSERVED_IN_BROWSER","OBSERVED_REQUEST","OBSERVED_REQUEST_RESOLVES_ACTION","OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION","OBSERVED_FORM_SUBMIT_RESOLVES_OWNER"}) result[name] = reasons.Contains(name) ? 1 : 0;
        result["MISMATCH"] = reasons.Contains("OBSERVED_REQUEST_MISMATCH") ? 1 : 0;
        result["AMBIGUOUS"] = reasons.Contains("OBSERVED_REQUEST_AMBIGUOUS") ? 1 : 0;
        result["JOINED"] = reasons.Contains("JOINED_BY_OBSERVED_ROUTE") ? 1 : 0;
        foreach (var kind in Kinds) result["HALKA_"+kind+"_GE_090"] = view.Links.Count(l=>l.Kind == kind && l.Confidence >= .90);
        foreach (var reason in view.Links.Where(l=>l.Confidence < .90).SelectMany(l=>l.Reasons.Split(", ")).Where(codes.Contains))
            result["TAVAN_"+reason] = result.GetValueOrDefault("TAVAN_"+reason)+1;
        return result;
    }
    internal static ISet<string> PackagedCodes()
    {
        try {
            var file = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory,"../../trace-map/packages/cli/src/trace-map-public-codes.js"));
            return Regex.Matches(File.ReadAllText(file), "\"([A-Za-z][A-Za-z0-9_]*)\"").Select(m=>m.Groups[1].Value).ToHashSet(StringComparer.Ordinal);
        } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return new HashSet<string>(); }
    }
}
