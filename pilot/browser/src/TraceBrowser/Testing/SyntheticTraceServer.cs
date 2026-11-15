using System.Text.Json;

namespace Trace.Browser.Testing;

/// <summary>
/// A synthetic stand-in for the V9 local TRACE server.
///
/// It answers the two endpoints V9 actually exposes, with the same auth rule, the
/// same query grammar and the same refusal codes, so the production client and the
/// production slice validation are exercised end to end without a real evidence
/// build (V10 sections 22 and 24). It invents no endpoint of its own.
/// </summary>
internal sealed class SyntheticTraceServer
{
    public const string Token = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
    public const string WrongToken = "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

    internal const string EvidenceSha256 = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    private const string BuildIdentity = "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8";

    private const string SliceSchema = "trace.pilot.interaction-slice/1";
    private const string EvidenceSchema = "trace.real-bank-pilot/1";

    /// <summary>Set to force an oversized answer for the response-bound test.</summary>
    public bool OversizedResponse { get; set; }

    /// <summary>Set to answer the pinned-authority refusal V9 returns as 409.</summary>
    public string? ForcedStopReason { get; set; }

    /// <summary>BANK HOTFIX 010: behave like a V9/V10 server without the endpoint.</summary>
    public bool UiBindingsNotFound { get; set; }

    /// <summary>BANK HOTFIX 010: the 409 a changed source produces on the locator endpoint.</summary>
    public string? UiBindingsStopReason { get; set; }

    /// <summary>BANK HOTFIX 010: override the locator body (grammar tests).</summary>
    public string? UiBindingsBody { get; set; }

    /// <summary>V12.7-A3: the exact /__trace/template-origins body to serve (null: the generated fixture set).</summary>
    public string? TemplateOriginsBody { get; set; }

    /// <summary>V12.7-A3: behave like a server without the endpoint.</summary>
    public bool TemplateOriginsNotFound { get; set; }

    /// <summary>V12.7-A4: the exact /__trace/attribute-origins body to serve (null: the generated A4 fixture set).</summary>
    public string? AttributeOriginsBody { get; set; }

    /// <summary>V12.7-A5: the exact /__trace/dynamic-dom-origins body to serve (null: the generated A5 fixture set).</summary>
    public string? DynamicDomOriginsBody { get; set; }
    public string? NetworkCausalityBody { get; set; }

    /// <summary>V12.7-A8: exact responses by path (query and fragment are never part of the lookup); null: none.</summary>
    public Func<string, LoopbackResponse?>? A8Route { get; set; }

    /// <summary>V12.7-A8: the exact /__trace/live-source-authority body (null: the generated A8 fixture set).</summary>
    public string? LiveSourceAuthorityBody { get; set; }

    /// <summary>V12.7-A8: the pinned-authority refusal the real server answers after source drift (409).</summary>
    public string? LiveSourceAuthorityStopReason { get; set; }

    /// <summary>V12.7-A8: live-source set requests served (the set is fetched after each interaction).</summary>
    public int LiveSourceAuthorityRequests;

    /// <summary>The wire shape of pilot-interaction-index.mjs uiBindingsResponse.</summary>
    public static string UiBindings() =>
        $$"""
        {"bindings":[{"locator":{"attributes":{"id":"btnHistory","type":"button"},"id":"btnHistory","kind":"ELEMENT_ID","schemaVersion":"trace.pilot.runtime-locator/1","scripts":[{"kind":"SCRIPT","path":"js/account.js","sha256":"{{SyntheticPage.AccountScriptSha256}}"}],"tag":"button"},"traceId":"{{SyntheticPage.RazorTraceId}}"},{"locator":{"attributes":{"onclick":"loadLimits()","type":"button"},"kind":"ONCLICK_ATTRIBUTE","schemaVersion":"trace.pilot.runtime-locator/1","scripts":[{"kind":"INLINE_SCRIPT","sha256":"{{SyntheticPage.InlineScriptSha256}}"}],"tag":"button"},"traceId":"{{SyntheticPage.RazorOnclickTraceId}}"}],"schemaVersion":"trace.pilot.ui-bindings/1","snapshotSha256":"{{EvidenceSha256}}","staticLocatorSetSha256":"{{SyntheticPage.StaticLocatorsSha256}}","staticLocators":{{SyntheticPage.StaticLocatorsJson}}}
        """;

    /// <summary>V12.7-A7: requests the server itself received per /api path (ground truth: a browser initiation is not a server receipt).</summary>
    public System.Collections.Concurrent.ConcurrentDictionary<string, int> ApiHits { get; } = new(StringComparer.Ordinal);

    public LoopbackResponse Handle(LoopbackRequest request)
    {
        var apiPath = request.Target.Split('?', '#')[0];
        if (apiPath.StartsWith("/api/", StringComparison.Ordinal)) ApiHits.AddOrUpdate(apiPath, 1, (_, count) => count + 1);
        if (request.Method != "GET") return new LoopbackResponse(405, "", "text/plain; charset=utf-8");
        // V12.7-A8: the live-source suite's exact byte table (root paths: the A8 URL mapping is exact).
        // Query and fragment never select a response; only the A8 suite installs a table.
        if (A8Route?.Invoke(apiPath) is { } a8) return a8;

        var path = request.Target;

        if (path == "/" || path == "/index.html") return LoopbackResponse.Html(SyntheticPage.Html);
        if (path == "/second.html") return LoopbackResponse.Html(SyntheticPage.SecondPageHtml);

        // BANK HOTFIX 010: server-rendered pages and their wwwroot asset.
        if (path == "/razor.html") return LoopbackResponse.Html(SyntheticPage.RazorHtml());
        if (path == "/razor-dup.html") return LoopbackResponse.Html(SyntheticPage.RazorHtml(duplicate: true));
        if (path == "/razor-drift.html") return LoopbackResponse.Html(SyntheticPage.RazorHtml(scriptVersion: "drift"));
        if (path == "/razor-changed.html") return LoopbackResponse.Html(SyntheticPage.RazorHtml(historyType: "submit"));
        if (path == "/plain.html") return LoopbackResponse.Html(SyntheticPage.UninstrumentedHtml);
        if (path == "/v126.html") return LoopbackResponse.Html(SyntheticPage.V126Html);
        if (path == "/v127.html") return LoopbackResponse.Html(SyntheticPage.V127Html);
        if (path == "/v127-frame.html") return LoopbackResponse.Html(SyntheticPage.V127FrameHtml);
        if (path == "/js/v127.js") return new LoopbackResponse(200, SyntheticPage.V127Script, "application/javascript; charset=utf-8");
        if (path == "/v127-real-jquery.html") return LoopbackResponse.Html(SyntheticPage.V127RealJqueryHtml);
        if (path == "/js/v127-real.js") return new LoopbackResponse(200, SyntheticPage.V127RealJqueryScript, "application/javascript; charset=utf-8");
        if (path == "/js/jquery-3.7.1.min.js") return new LoopbackResponse(200, LoadJQueryFixture(), "application/javascript; charset=utf-8");
        // V12.7-A2: embedded fixture files, served by exact allow-listed name only.
        if (path.StartsWith("/v127-a2/", StringComparison.Ordinal) && LoadA2Fixture(path["/v127-a2/".Length..]) is { } fixture) return fixture;
        // V12.7-A3: served fixture pages (allow-listed) and the fixture repository's wwwroot scripts.
        if (path.StartsWith("/v127-a3/", StringComparison.Ordinal) && LoadA3Fixture(path["/v127-a3/".Length..]) is { } a3) return a3;
        if (path == "/js/account-detail.js") return new LoopbackResponse(200, LoadResource("TRACE_BROWSER.v127-a3-src.Web\\wwwroot\\js\\account-detail.js"), "application/javascript; charset=utf-8");
        if (path == "/js/early-analytics.js") return new LoopbackResponse(200, LoadResource("TRACE_BROWSER.v127-a3.early-analytics.js"), "application/javascript; charset=utf-8");
        // V12.7-A4: served fixture pages (allow-listed) and the A4 fixture repository's wwwroot script.
        if (path.StartsWith("/v127-a4/", StringComparison.Ordinal) && LoadA4Fixture(path["/v127-a4/".Length..]) is { } a4) return a4;
        if (path == "/js/a4-attributes.js") return new LoopbackResponse(200, LoadResource("TRACE_BROWSER.v127-a4-src.Web\\wwwroot\\js\\a4-attributes.js"), "application/javascript; charset=utf-8");
        // V12.7-A5: the A5 fixture repository's wwwroot, served byte-exactly as the analyzed snapshot.
        if (path.StartsWith("/v127-a5/", StringComparison.Ordinal) && LoadA5Fixture(path["/v127-a5/".Length..]) is { } a5) return a5;
        // V12.7-A6: served as LF like A5, so the served bytes equal the analyzed bytes on any checkout line-ending policy.
        if (path == "/v127-a6/a6.html") return LoopbackResponse.Html(A6Served("Web/wwwroot/a6.html"));
        if (path == "/v127-a6/a6-sw.js") return new LoopbackResponse(200,
            A6Served("Web/wwwroot/a6-sw.js"), "application/javascript; charset=utf-8");
        if (path == "/v127-a6/js/a6.js") return new LoopbackResponse(200,
            A6Served("Web/wwwroot/js/a6.js"), "application/javascript; charset=utf-8");
        // V12.7 NAV: navigation-causality fixture pages and controls (allow-listed names only).
        if (apiPath.StartsWith("/v127-nav/", StringComparison.Ordinal) && LoadNavFixture(apiPath["/v127-nav/".Length..]) is { } nav) return nav;
        // V12.7-A7: served as LF like A6 (query ignored: the privacy run puts a sentinel in the page URL).
        if (apiPath is "/v127-a7/a7.html" or "/v127-a7/a7-frame.html") return LoopbackResponse.Html(A7Served("Web/wwwroot" + apiPath["/v127-a7".Length..]));
        if (apiPath is "/v127-a7/js/a7.js" or "/v127-a7/a7-sw.js") return new LoopbackResponse(200,
            A7Served("Web/wwwroot" + apiPath["/v127-a7".Length..]), "application/javascript; charset=utf-8");
        if (apiPath == "/api/redirect") return new LoopbackResponse(302, "", "text/plain; charset=utf-8", Location: "/api/history");
        if (apiPath == "/api/cached") return new LoopbackResponse(200, "A7_CACHED", "text/plain; charset=utf-8", CacheControl: "max-age=600");
        if (apiPath == "/api/drop") return new LoopbackResponse(200, "", Drop: true);
        if (path == "/form.html") return LoopbackResponse.Html(SyntheticPage.FormHtml);
        if (path == "/frame.html") return LoopbackResponse.Html(SyntheticPage.FrameHtml);
        if (path == "/strict-csp.html") return new LoopbackResponse(200, SyntheticPage.UninstrumentedHtml,
            "text/html; charset=utf-8", "default-src 'none'; script-src 'none'");
        if (path.StartsWith("/js/account.js", StringComparison.Ordinal))
        {
            var script = path.EndsWith("v=drift", StringComparison.Ordinal) ? SyntheticPage.DriftedAccountScript : SyntheticPage.AccountScript;
            return new LoopbackResponse(200, script, "application/javascript; charset=utf-8");
        }

        var isTrace = path.StartsWith("/__trace/", StringComparison.Ordinal);
        if (!isTrace) return LoopbackResponse.NotFound();

        // Same rule as V9: no token or a wrong token is 401 before anything else.
        if (!request.Headers.TryGetValue("X-Trace-Token", out var token) || token != Token)
        {
            return new LoopbackResponse(401, "Unauthorized", "text/plain; charset=utf-8");
        }

        if (path is "/__trace/ready" or "/__trace/health")
        {
            return LoopbackResponse.Json(200, """{"status":"ok","ready":true}""");
        }

        if (path == "/__trace/ui-bindings")
        {
            if (UiBindingsNotFound) return LoopbackResponse.NotFound();
            if (UiBindingsStopReason is { } stop)
            {
                return LoopbackResponse.Json(409, JsonSerializer.Serialize(new Dictionary<string, string> { ["state"] = "TRACE_STOPPED", ["reason"] = stop }));
            }
            return LoopbackResponse.Json(200, UiBindingsBody ?? UiBindings());
        }

        if (path == "/__trace/template-origins")
        {
            if (TemplateOriginsNotFound) return LoopbackResponse.NotFound();
            return LoopbackResponse.Json(200, TemplateOriginsBody ?? A3TemplateOrigins());
        }

        if (path == "/__trace/attribute-origins")
        {
            return LoopbackResponse.Json(200, AttributeOriginsBody ?? A4AttributeOrigins());
        }

        if (path == "/__trace/dynamic-dom-origins")
        {
            return LoopbackResponse.Json(200, DynamicDomOriginsBody ?? A5DynamicDomOrigins());
        }
        if (path == "/__trace/network-causality")
        {
            return LoopbackResponse.Json(200, NetworkCausalityBody ?? A6NetworkCausality());
        }
        if (path == "/__trace/live-source-authority")
        {
            Interlocked.Increment(ref LiveSourceAuthorityRequests);
            if (LiveSourceAuthorityStopReason is { } stopped)
                return LoopbackResponse.Json(409, JsonSerializer.Serialize(new Dictionary<string, string> { ["state"] = "TRACE_STOPPED", ["reason"] = stopped }));
            return LoopbackResponse.Json(200, LiveSourceAuthorityBody ?? A8LiveSourceAuthority());
        }

        if (!path.StartsWith("/__trace/pilot-interaction", StringComparison.Ordinal))
        {
            return LoopbackResponse.NotFound();
        }

        const string prefix = "/__trace/pilot-interaction?traceId=";
        if (!path.StartsWith(prefix, StringComparison.Ordinal))
        {
            return LoopbackResponse.Json(400,
                """{"state":"TRACE_STOPPED","reason":"PILOT_INTERACTION_QUERY_INVALID"}""");
        }

        var traceId = path[prefix.Length..];
        if (traceId.Length != 64 || !traceId.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f'))
        {
            return LoopbackResponse.Json(400,
                """{"state":"TRACE_STOPPED","reason":"PILOT_INTERACTION_QUERY_INVALID"}""");
        }

        if (ForcedStopReason is { } reason)
        {
            return LoopbackResponse.Json(409,
                JsonSerializer.Serialize(new Dictionary<string, string>
                {
                    ["state"] = "TRACE_STOPPED",
                    ["reason"] = reason
                }));
        }

        if (OversizedResponse)
        {
            // Past the client's 1 MiB bound; it must refuse rather than buffer it.
            var padding = new string('a', 1024 * 1024 + 4096);
            return LoopbackResponse.Json(200, $$"""{"padding":"{{padding}}"}""");
        }

        var matchCount = traceId is SyntheticPage.TraceId or SyntheticPage.RazorTraceId or SyntheticPage.RazorOnclickTraceId ? 1 : 0;
        var graphs = matchCount == 1 ? Graph(traceId) : "";
        return LoopbackResponse.Json(200, Slice(traceId, matchCount, graphs));
    }

    private static readonly HashSet<string> A2Fixtures = new(StringComparer.Ordinal)
    {
        "a2.html", "a2.js", "a2-frame.html", "a2-jquery.html", "a2-jquery.js", "a2-parity.html", "a2-parity.js",
        "a2-perf.html", "a2-perf.js", "a2-frames.html",
        // V12.7-A2 FIX1 adversarial fixtures.
        "a2-attack.html", "a2-attack.js", "a2-zone.html", "a2-zone.js", "a2-docopen.html", "a2-docopen.js", "a2-docopen-noop.html",
        "a2-realm.html", "a2-realm-frame.html", "a2-doc-parity.html", "a2-lifecycle-parity.js", "a2-stack.html", "a2-stack.js",
        "a2-collision.html",
        // V1 adversarial verification fixtures (H1, H2, H3).
        "a2-h1.html", "a2-h1.js", "a2-h2.html", "a2-h2-frame.html", "a2-h2.js", "a2-h2-wrap.html", "a2-h2-wrap.js", "a2-h2-forge.html", "a2-h2-forge.js",
        "a2-h3.html", "a2-h3.js"
    };

    private static LoopbackResponse? LoadA2Fixture(string name)
    {
        // A2 FIX1: a query only forces a fresh document; it selects nothing.
        var query = name.IndexOf('?', StringComparison.Ordinal);
        if (query >= 0) name = name[..query];
        if (!A2Fixtures.Contains(name)) return null;
        var text = LoadResource("TRACE_BROWSER.v127-a2." + name);
        return name.EndsWith(".js", StringComparison.Ordinal)
            ? new LoopbackResponse(200, text, "application/javascript; charset=utf-8")
            : LoopbackResponse.Html(text);
    }

    private static readonly HashSet<string> NavFixtures = new(StringComparer.Ordinal)
    {
        "nav.html", "native-form.html", "nav.js", "nav-target.html", "nav-frame.html", "nav-attack.html", "nav-attack.js"
    };

    private static LoopbackResponse? LoadNavFixture(string name)
    {
        if (!NavFixtures.Contains(name)) return null;
        var text = LoadResource("TRACE_BROWSER.v127-nav." + name);
        return name.EndsWith(".js", StringComparison.Ordinal)
            ? new LoopbackResponse(200, text, "application/javascript; charset=utf-8")
            : LoopbackResponse.Html(text);
    }

    private static readonly HashSet<string> A3Fixtures = new(StringComparer.Ordinal)
    {
        "a3-detail.html", "a3-detail-dynamic.html", "a3-early.html", "a3-repair.html", "a3-frame.html", "a3-docopen.html", "a3-help.html", "a3-hostile.html",
        "a3-parity.html", "a3-unquoted.html", "a3-tokenizer.html", "a3-optout.html"
    };

    private static LoopbackResponse? LoadA3Fixture(string name)
    {
        var query = name.IndexOf('?', StringComparison.Ordinal);
        var arguments = query >= 0 ? name[(query + 1)..] : string.Empty;
        if (query >= 0) name = name[..query];
        // Parser-created load: n literal rows, no script (bounds and performance).
        if (name == "a3-perf.html" && arguments.StartsWith("n=", StringComparison.Ordinal) &&
            int.TryParse(arguments[2..].Split('&')[0], System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var rows) && rows is > 0 and <= 250000)
        {
            var html = new System.Text.StringBuilder("<!DOCTYPE html><html lang=\"tr\"><head><meta charset=\"utf-8\" /><title>Perf</title></head><body><main id=\"perfMain\">");
            for (var i = 0; i < rows; i++) html.Append("<i class=\"perf-row\"></i>");
            html.Append("<button id=\"perfTarget\" type=\"button\">Target</button></main></body></html>");
            return LoopbackResponse.Html(html.ToString());
        }
        if (!A3Fixtures.Contains(name)) return null;
        return LoopbackResponse.Html(LoadResource("TRACE_BROWSER.v127-a3." + name));
    }

    private static readonly HashSet<string> A4Fixtures = new(StringComparer.Ordinal)
    {
        "a4-attributes.html", "a4-docopen.html", "a4-frame.html", "a4-hostile.html"
    };

    private static LoopbackResponse? LoadA4Fixture(string name)
    {
        var query = name.IndexOf('?', StringComparison.Ordinal);
        var arguments = query >= 0 ? name[(query + 1)..] : string.Empty;
        if (query >= 0) name = name[..query];
        // Performance/bounds load: n parser rows with a attributes each, then an
        // optional script doing w attribute writes spread over the rows.
        if (name == "a4-perf.html")
        {
            int Argument(string key, int max)
            {
                foreach (var part in arguments.Split('&'))
                {
                    if (part.StartsWith(key + "=", StringComparison.Ordinal) &&
                        int.TryParse(part[(key.Length + 1)..], System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var value) &&
                        value >= 0 && value <= max) return value;
                }
                return 0;
            }
            var rows = Argument("n", 250000);
            var attributes = Argument("a", 60);
            var writes = Argument("w", 1000000);
            var html = new System.Text.StringBuilder("<!DOCTYPE html><html lang=\"tr\"><head><meta charset=\"utf-8\" /><title>Perf</title></head><body><main id=\"perfMain\">");
            var row = new System.Text.StringBuilder("<i class=\"perf-row\"");
            for (var a = 0; a < attributes; a++) row.Append(" data-a").Append(a).Append("=\"v\"");
            row.Append("></i>");
            var rowText = row.ToString();
            for (var i = 0; i < rows; i++) html.Append(rowText);
            html.Append("<button id=\"perfTarget\" type=\"button\">Target</button></main>");
            if (writes > 0)
                html.Append("<script>(() => { const rows = document.getElementsByClassName('perf-row'); const start = performance.now(); for (let i = 0; i < ")
                    .Append(writes).Append("; i++) rows[i % rows.length].setAttribute('data-w', String(i & 7)); window.__a4WriteMs = performance.now() - start; })();</script>");
            html.Append("</body></html>");
            return LoopbackResponse.Html(html.ToString());
        }
        if (!A4Fixtures.Contains(name)) return null;
        return LoopbackResponse.Html(LoadResource("TRACE_BROWSER.v127-a4." + name));
    }

    /// <summary>
    /// V12.7-A5: a wwwroot file of the A5 fixture repository, with exactly the bytes the
    /// generator analyzed (generate-a5-dynamic-dom-origins.mjs a5ServedBytes): LF line
    /// endings, js/a5-crlf.js with CRLF and js/a5-bom.js with a UTF-8 BOM. Also a
    /// generated performance page and one script that is NOT in the snapshot
    /// (alt/js/a5-dom.js: the same URL suffix with different bytes).
    /// </summary>
    private static LoopbackResponse? LoadA5Fixture(string name)
    {
        var query = name.IndexOf('?', StringComparison.Ordinal);
        var arguments = query >= 0 ? name[(query + 1)..] : string.Empty;
        if (query >= 0) name = name[..query];
        if (name.Length == 0 || name.Contains("..", StringComparison.Ordinal) || name.Contains('\\')) return null;
        if (name == "a5-perf.html")
        {
            var rows = 0;
            foreach (var part in arguments.Split('&'))
            {
                if (part.StartsWith("n=", StringComparison.Ordinal) && int.TryParse(part[2..], System.Globalization.NumberStyles.None,
                        System.Globalization.CultureInfo.InvariantCulture, out var value) && value is >= 0 and <= 200000) rows = value;
            }
            var html = new System.Text.StringBuilder("<!DOCTYPE html><html lang=\"tr\"><head><meta charset=\"utf-8\" /><title>Perf</title>" +
                "<style>button{min-width:48px;min-height:22px}</style></head><body><main id=\"perfMain\">");
            for (var i = 0; i < rows; i++) html.Append("<i class=\"perf-row\"></i>");
            html.Append("<section id=\"host\"></section></main><script src=\"js/a5-dom.js\"></script></body></html>");
            return LoopbackResponse.Html(html.ToString());
        }
        string text;
        if (name == "lib/jquery/jquery-3.7.1.min.js") text = LoadJQueryFixture();
        else if (name == "alt/js/a5-dom.js") text = A5Source("Web/wwwroot/js/a5-dom.js").Replace("'c01'", "'x01'", StringComparison.Ordinal);
        else
        {
            using var stream = typeof(SyntheticTraceServer).Assembly.GetManifestResourceStream("TRACE_BROWSER.v127-a5-src.Web\\wwwroot\\" + name.Replace('/', '\\'));
            if (stream is null) return null;
            using var reader = new StreamReader(stream, System.Text.Encoding.UTF8, detectEncodingFromByteOrderMarks: false);
            text = reader.ReadToEnd();
        }
        text = text.Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');
        if (name.EndsWith("/a5-crlf.js", StringComparison.Ordinal)) text = text.Replace("\n", "\r\n", StringComparison.Ordinal);
        if (name.EndsWith("/a5-bom.js", StringComparison.Ordinal)) text = "﻿" + text;
        if (name.EndsWith(".html", StringComparison.Ordinal)) return LoopbackResponse.Html(text);
        return name.EndsWith(".js", StringComparison.Ordinal) ? new LoopbackResponse(200, text, "application/javascript; charset=utf-8") : null;
    }

    /// <summary>V12.7-A5: the A3 template origin set of the A5 fixture repository (production analyzer and projection).</summary>
    public static string A5TemplateOrigins() => LoadResource("TRACE_BROWSER.v127-a5.a5-template-origins.json").TrimEnd();

    /// <summary>V12.7-A5: the dynamic DOM callsite set of the A5 fixture repository, same snapshot.</summary>
    public static string A5DynamicDomOrigins() => LoadResource("TRACE_BROWSER.v127-a5.a5-dynamic-dom-origins.json").TrimEnd();
    public static string A6NetworkCausality() => LoadResource("TRACE_BROWSER.v127-a6.a6-network-causality.json").TrimEnd();
    public static string A6Source() => A6Served("Web/wwwroot/js/a6.js");

    /// <summary>V12.7-A7: the A6-format direct-fetch set of the A7 fixture repository (production analyzer and projection).</summary>
    public static string A7NetworkCausality() => LoadResource("TRACE_BROWSER.v127-a7.a7-network-causality.json").TrimEnd();
    public static string A7Source() => A7Served("Web/wwwroot/js/a7.js");

    /// <summary>V12.7-A8: the generated sets of the A8 fixture repositories (production analyzers, one synthetic snapshot).</summary>
    public static string A8LiveSourceAuthority() => LoadResource("TRACE_BROWSER.v127-a8.a8-live-source-authority.json").TrimEnd();
    public static string A8NetworkCausality() => LoadResource("TRACE_BROWSER.v127-a8.a8-network-causality.json").TrimEnd();
    public static string A8TemplateOrigins() => LoadResource("TRACE_BROWSER.v127-a8.a8-template-origins.json").TrimEnd();
    public static string A8DynamicDomOrigins() => LoadResource("TRACE_BROWSER.v127-a8.a8-dynamic-dom-origins.json").TrimEnd();
    public const int A8PerfFiles = 70;
    public static string A8PerfPath(int index) => "Web/wwwroot/js/perf/a8-perf-" + index.ToString("00", System.Globalization.CultureInfo.InvariantCulture) + ".js";
    public static string A8PerfText(int index)
    {
        var number = index.ToString("00", System.Globalization.CultureInfo.InvariantCulture);
        return "// V12.7-A8 performance fixture " + number + "\nfunction a8Perf" + number + "() {\n  fetch('/api/perf');\n}\n";
    }

    /// <summary>
    /// V12.7-A8: a snapshot file of the A8 fixture repositories with exactly the bytes the
    /// generator analyzed (generate-a8-live-source-authority.mjs a8ServedBytes): UTF-8 with
    /// LF line endings, js/a8-crlf.js with CRLF, js/a8-bom.js with a UTF-8 BOM, the generated
    /// Latin-1 file and performance scripts. Null: not a snapshot file.
    /// </summary>
    public static byte[]? A8Snapshot(string repository, string path)
    {
        if (repository == "bank-web" && path == "Web/wwwroot/js/a8-latin1.js")
            return [.. System.Text.Encoding.Latin1.GetBytes("// V12.7-A8: stored in Latin-1, not UTF-8 (caf"), 0xE9,
                .. System.Text.Encoding.Latin1.GetBytes(").\nfunction a8Latin() {\n  fetch('/api/latin');\n}\n")];
        for (var index = 0; index < A8PerfFiles; index++)
            if (repository == "bank-web" && path == A8PerfPath(index)) return System.Text.Encoding.UTF8.GetBytes(A8PerfText(index));
        var prefix = repository switch { "bank-web" => "TRACE_BROWSER.v127-a8-src.", "bank-admin" => "TRACE_BROWSER.v127-a8-admin.", _ => null };
        if (prefix is null) return null;
        using var stream = typeof(SyntheticTraceServer).Assembly.GetManifestResourceStream(prefix + path.Replace('/', '\\'));
        if (stream is null) return null;
        using var reader = new StreamReader(stream, System.Text.Encoding.UTF8, detectEncodingFromByteOrderMarks: false);
        var text = reader.ReadToEnd().Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');
        if (repository == "bank-web" && path == "Web/wwwroot/js/a8-crlf.js") text = text.Replace("\n", "\r\n", StringComparison.Ordinal);
        var bytes = System.Text.Encoding.UTF8.GetBytes(text);
        return repository == "bank-web" && path == "Web/wwwroot/js/a8-bom.js" ? [0xEF, 0xBB, 0xBF, .. bytes] : bytes;
    }

    /// <summary>V12.7-A7: an embedded A7 fixture file exactly as served and analyzed: UTF-8, LF line endings.</summary>
    public static string A7Served(string path)
    {
        using var stream = typeof(SyntheticTraceServer).Assembly.GetManifestResourceStream("TRACE_BROWSER.v127-a7-src." + path.Replace('/', '\\'))
            ?? throw new InvalidOperationException("fixture resource is missing: " + path);
        using var reader = new StreamReader(stream, System.Text.Encoding.UTF8, detectEncodingFromByteOrderMarks: false);
        return reader.ReadToEnd().Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');
    }

    /// <summary>V12.7-A6: an embedded A6 fixture file exactly as served and analyzed: UTF-8, LF line endings.
    /// A checkout may materialize the fixture with CRLF (core.autocrlf); the generator applies the same transform.</summary>
    public static string A6Served(string path)
    {
        using var stream = typeof(SyntheticTraceServer).Assembly.GetManifestResourceStream("TRACE_BROWSER.v127-a6-src." + path.Replace('/', '\\'))
            ?? throw new InvalidOperationException("fixture resource is missing: " + path);
        using var reader = new StreamReader(stream, System.Text.Encoding.UTF8, detectEncodingFromByteOrderMarks: false);
        return reader.ReadToEnd().Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\r', '\n');
    }

    /// <summary>V12.7-A5: an embedded A5 fixture repository source file (ground truth), by repo-relative path, LF.</summary>
    public static string A5Source(string path)
    {
        using var stream = typeof(SyntheticTraceServer).Assembly.GetManifestResourceStream("TRACE_BROWSER.v127-a5-src." + path.Replace('/', '\\'))
            ?? throw new InvalidOperationException("fixture resource is missing: " + path);
        using var reader = new StreamReader(stream, System.Text.Encoding.UTF8, detectEncodingFromByteOrderMarks: false);
        return reader.ReadToEnd().Replace("\r\n", "\n", StringComparison.Ordinal);
    }

    /// <summary>V12.7-A5: the exact pre-A5 observer (2265304), used only for the WebView2 overhead comparison.</summary>
    public static string LoadA4FinalObserver() => LoadResource("TRACE_BROWSER.event-registry-a4-final-2265304.js");

    /// <summary>V12.7-A4: the A3 template origin set of the A4 fixture repository (production analyzer and projection).</summary>
    public static string A4TemplateOrigins() => LoadResource("TRACE_BROWSER.v127-a4.a4-template-origins.json").TrimEnd();

    /// <summary>V12.7-A4: the attribute origin set of the A4 fixture repository, bound to <see cref="A4TemplateOrigins"/>.</summary>
    public static string A4AttributeOrigins() => LoadResource("TRACE_BROWSER.v127-a4.a4-attribute-origins.json").TrimEnd();

    /// <summary>V12.7-A4: an embedded A4 fixture repository source file (ground truth), by repo-relative path.</summary>
    public static string A4Source(string path) => LoadResource("TRACE_BROWSER.v127-a4-src." + path.Replace('/', '\\')).Replace("\r\n", "\n", StringComparison.Ordinal);

    /// <summary>V12.7-A4: the exact pre-A4 observer (04c1ba4), used only for the WebView2 overhead comparison.</summary>
    public static string LoadA3FinalObserver() => LoadResource("TRACE_BROWSER.event-registry-a3-final-04c1ba4.js");

    /// <summary>V12.7-A3: the template origin set generated from the fixture repository (production analyzer and server projection).</summary>
    public static string A3TemplateOrigins() => LoadResource("TRACE_BROWSER.v127-a3.a3-template-origins.json").TrimEnd();

    /// <summary>HOTFIX-013: the A3-F1 adversarial matrix (served markup and its expected runtime attributes).</summary>
    public static string A3F1Matrix() => LoadResource("TRACE_BROWSER.v127-a3.a3-f1-matrix.json");

    /// <summary>V12.7-A3: an embedded fixture repository source file (ground truth), by repo-relative path.</summary>
    public static string A3Source(string path) => LoadResource("TRACE_BROWSER.v127-a3-src." + path.Replace('/', '\\')).Replace("\r\n", "\n", StringComparison.Ordinal);

    /// <summary>V12.7-A3: the exact pre-A3 observer (84e9e26), used only for the WebView2 overhead comparison.</summary>
    public static string LoadA2FinalObserver() => LoadResource("TRACE_BROWSER.event-registry-a2-final-84e9e26.js");

    /// <summary>V12.7-A3: the shipped observer (host capability placeholder left in place), for the same comparison.</summary>
    public static string LoadCurrentObserver() => LoadResource("TRACE_BROWSER.event-registry.js");

    /// <summary>The exact A1 observer, used only for the WebView2 overhead comparison.</summary>
    public static string LoadA1BaselineObserver() => LoadResource("TRACE_BROWSER.event-registry-a1-478442c.js");

    /// <summary>The exact original A2 observer (d836c07), used only for the WebView2 overhead comparison.</summary>
    public static string LoadA2BaselineObserver() => LoadResource("TRACE_BROWSER.event-registry-a2-d836c07.js");

    internal static string M2Resource(string name) => LoadResource("TRACE_BROWSER.v127-m2." + name);

    private static string LoadResource(string name)
    {
        using var stream = typeof(SyntheticTraceServer).Assembly.GetManifestResourceStream(name)
            ?? throw new InvalidOperationException("fixture resource is missing: " + name);
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    private static string LoadJQueryFixture()
    {
        using var stream = typeof(SyntheticTraceServer).Assembly.GetManifestResourceStream("TRACE_BROWSER.jquery-3.7.1.min.js")
            ?? throw new InvalidOperationException("A1 jQuery fixture is missing");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    /// <summary>The exact wire shape V9's interactionResponse emits.</summary>
    public static string Slice(string traceId, int matchCount, string graphs) =>
        $$"""
        {"evidenceSha256":"{{EvidenceSha256}}","matchCount":{{matchCount}},"pilotEvidence":{"bridge":{"bindings":[],"interactionGraphs":[{{graphs}}]},"schemaVersion":"{{EvidenceSchema}}"},"schemaVersion":"{{SliceSchema}}","traceId":"{{traceId}}"}
        """;

    /// <summary>
    /// A five node chain whose last proven edge is the controller. The stop reason
    /// is carried by the evidence, not decided by the browser.
    /// </summary>
    public static string Graph(string traceId) =>
        $$"""
        {"traceId":"{{traceId}}","buildIdentity":"{{BuildIdentity}}","level":"TRACE_STOPPED","stopReason":"DOWNSTREAM_DOTNET_SERVICE_DATA_LINK_UNSUPPORTED","nodes":[{"type":"UI_ELEMENT","traceId":"{{traceId}}","verificationState":"CONFIRMED"},{"type":"UI_SOURCE","file":"src/payments/TransferForm.tsx","line":84,"column":12,"verificationState":"CONFIRMED"},{"type":"HTTP","method":"POST","pathname":"/api/v1/transfers","repoId":"bank-web","verificationState":"CONFIRMED"},{"type":"CONTRACT","contractId":"transfers-v1","operationSignature":"POST /api/v1/transfers","verificationState":"CONFIRMED"},{"type":"CONTROLLER","file":"src/Api/TransfersController.cs","line":41,"column":8,"identity":"Bank.Api.TransfersController.Create","repoId":"bank-api","verificationState":"CONFIRMED"}],"edges":[{"type":"MAPS_TO","verificationState":"CONFIRMED"},{"type":"CALLS","verificationState":"CONFIRMED"},{"type":"BINDS_EXACT_CONTRACT","verificationState":"CONFIRMED"},{"type":"ROUTES_TO","verificationState":"CONFIRMED"}]}
        """;
}
