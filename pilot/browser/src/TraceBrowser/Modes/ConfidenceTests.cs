using System.Text.Json;
using System.Windows.Controls;
using System.Windows.Media;
using Trace.Browser.Testing;
using Trace.Browser.Trace;
using Trace.Browser.Ui;

namespace Trace.Browser.Modes;

internal static class ConfidenceTests
{
    public static void Run(TestLog log)
    {
        foreach (var score in new[] { 0d, .64, .65, .89, .90, 1d })
        {
            var json = JsonSerializer.Serialize(new { evidenceClass = "STATIC_ESTIMATE", chainConfidence = score,
                links = new[] { new { kind = "UI", file = "Views/Home.cshtml", line = 7, symbol = "button #open", confidence = score, reasons = new[] { "SELECTOR_UNIQUE" } } } });
            using var doc = JsonDocument.Parse(json);
            var view = ConfidenceView.Parse(doc.RootElement);
            var panel = new StackPanel();
            ConfidenceRenderer.Render(panel, view);
            log.Check(view.ReviewRequired == (score < .90), "confidence threshold " + score);
            var header = (TextBlock)panel.Children[0];
            log.Check(header.Text.Contains(view.Label, StringComparison.Ordinal), "render label " + score);
            var expected = score >= .90 ? Brushes.ForestGreen : score >= .65 ? Brushes.DarkGoldenrod : Brushes.Gray;
            log.Check(header.Foreground == expected, "render color " + score);
            var card = (StackPanel)panel.Children[2];
            log.Check(((TextBlock)card.Children[1]).Text == "Views/Home.cshtml:7" && ((TextBlock)card.Children[2]).Text == "button #open" &&
                ((TextBlock)card.Children[3]).Text == "SELECTOR_UNIQUE", "render location symbol reason " + score);
        }
        using var invalid = JsonDocument.Parse("{}");
        log.Check(ConfidenceView.Parse(invalid.RootElement).ReviewRequired, "malformed stays review");
        var missing = ConfidenceView.Missing("TRACE_MAP_TIMEOUT");
        var target = new StackPanel();
        ConfidenceRenderer.Render(target, missing);
        log.Check(target.Children.Count == 3 && missing.Confidence == 0, "timeout retains visible unresolved chain");
        using var cap = JsonDocument.Parse("{\"evidenceClass\":\"STATIC_ESTIMATE\",\"chainConfidence\":1,\"links\":[{\"kind\":\"UI\",\"file\":null,\"line\":null,\"symbol\":null,\"confidence\":0.45,\"reasons\":[]}]}");
        log.Check(ConfidenceView.Parse(cap.RootElement).Confidence == .45, "chain cannot exceed weakest link");
        ObservationTests(log);
        ActionResolutionTests(log);
        CompositionResolutionTests(log);
        FormOwnerResolutionTests(log);
        FormNavigationPairingTests(log);
    }

    private static void FormNavigationPairingTests(TestLog log)
    {
        const string url="http://127.0.0.1:1234/save/12";
        var origin=new Uri("http://127.0.0.1:1234/home");
        var positive=new BrowserObservation();
        positive.RecordFormNavigation(1050,1000,"POST",url+"?SYNTHETIC_PRIVATE_QUERY=hidden",true);
        positive.Record(1100,"POST",url,"Document");
        var observed=positive.Requests(1000,origin);
        log.Check(observed.Count == 1 && observed[0].FormOwnerObserved,"one native Document request pairs with one earlier live form observation");
        log.Check(!JsonSerializer.Serialize(observed).Contains("hidden"),"form navigation query never retained");
        positive.RecordFormNavigation(1049,1000,"POST",url,true,true);
        log.Check(positive.Requests(1000,origin)[0].FormOwnerObserved,"scheduled and requested notifications represent one form navigation");
        positive.RecordFormNavigation(1048,1000,"POST",url,true,true);
        log.Check(!positive.Requests(1000,origin)[0].FormOwnerObserved,"two scheduled submissions remain ambiguous despite requested notification");
        foreach (var kind in new[] {"match","no-navigation","post","other-path","other-origin","fetch"})
        {
            var collector=new BrowserObservation();
            var stamp=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            using var capture=JsonDocument.Parse(JsonSerializer.Serialize(new {key=collector.Key,page="/home",selector="#search",@event="click",started=stamp,observed=true,samePageGetForm=true}));
            collector.ReadClick(capture.RootElement,origin.AbsoluteUri);
            var target=kind == "other-path" ? url : kind == "other-origin" ? "http://127.0.0.1:9999/home" : origin.AbsoluteUri;
            var method=kind == "post" ? "POST" : "GET";
            if (kind != "no-navigation") collector.RecordFormNavigation(stamp+1,stamp,method,target,false);
            collector.Record(stamp+2,method,target,kind == "fetch" ? "Fetch" : "Document");
            var requests=collector.Requests(stamp,new Uri(target));
            log.Check(requests[0].FormOwnerObserved == (kind == "match"),"same-page GET boolean needs native form navigation, exact origin/path/method and Document " + kind);
        }
        foreach (var kind in new[] {"none","false","method","path","origin","other-click","expired","duplicate","fetch"})
        {
            var collector=new BrowserObservation();
            if (kind != "none") collector.RecordFormNavigation(kind == "expired" ? 3100 : 1050,kind == "other-click" ? 999 : 1000,
                kind == "method" ? "GET" : "POST",kind == "path" ? url+"/other" : kind == "origin" ? "http://127.0.0.1:9999/save/12" : url,kind != "false");
            if (kind == "duplicate") collector.RecordFormNavigation(1051,1000,"POST",url,true);
            collector.Record(1100,"POST",url,kind == "fetch" ? "Fetch" : "Document");
            log.Check(!collector.Requests(1000,origin)[0].FormOwnerObserved,"unpaired/ambiguous navigation remains unobserved " + kind);
        }
    }

    private static void FormOwnerResolutionTests(TestLog log)
    {
        const string code = "OBSERVED_FORM_SUBMIT_RESOLVES_OWNER";
        var ui = new ConfidenceLink("UI","—","#save",.65,"STATIC_UI");
        var endpoint = new ConfidenceLink("ENDPOINT","—","—",.94,"STATIC_ROUTE","POST","/save/{id:int}");
        var request = new ObservedRequest("POST","/save/12") {Context="Document",FormOwnerObserved=true};
        foreach (var reason in new[] {"FORM_OWNER_CONFIDENCE_CAPPED","FORM_OWNER_SYNTAX","FORM_SUBMIT_TAGHELPER_UNVERIFIED",
            "FORM_OWNER_SYNTAX, FORM_OWNER_CONFIDENCE_CAPPED"})
        {
            var form = new ConfidenceLink("FORM","View.cshtml:7","form",.65,reason);
            var source = new ConfidenceView(new[] {ui,form,endpoint},.65);
            var result = BrowserObservation.Apply(source,true,new[] {request});
            log.Check(result.Links[1].Confidence == .95 && result.Links[1].Reasons == code && result.Links[1].Observed && result.Confidence == .95,
                "native matched form submission resolves only owner limit " + reason);
            log.Check(result.Links[1].Location == form.Location && result.Links[1].Symbol == form.Symbol && source.Links[1] == form,
                "FORM observation preserves static identity and source");
            log.Check(ClickSummary.Counts(result,null,new HashSet<string>())[code] == 1,"FORM summary counts observed click");
            foreach (var requests in new[] {Array.Empty<ObservedRequest>(),new[] {request,request},new[] {request with {Method="GET"}},
                new[] {request with {Path="/other"}},new[] {request with {Context="Fetch"}},new[] {request with {Context="XmlHttpRequest"}},
                new[] {request with {FormOwnerObserved=false}},new[] {request with {Context=""}}})
                log.Check(BrowserObservation.Apply(source,true,requests).Links[1] == form,
                    "unobserved/non-document/mismatch/ambiguous submission preserves FORM ceiling");
            log.Check(BrowserObservation.Apply(source,false,new[] {request}).Links[1] == form,"FORM repair needs trusted unique UI");
            foreach (var other in new[] {"FORM_OWNER_UNRESOLVED","SCRIPT_MARKUP_CONDITIONAL","UNKNOWN_CAP","OBSERVED_REQUEST_MISMATCH"})
            {
                var limited = form with {Reasons=reason+", "+other};
                log.Check(BrowserObservation.Apply(source with {Links=new[] {ui,limited,endpoint}},true,new[] {request}).Links[1] == limited,
                    "additional FORM ceiling survives " + other);
            }
            var service = new ConfidenceLink("SERVICE","Service.cs:4","Save",.65,"STATIC_LIMIT");
            log.Check(BrowserObservation.Apply(source with {Links=new[] {ui,form,endpoint,service}},true,new[] {request}).Confidence == .65,
                "FORM repair leaves unrelated chain ceiling intact");
            var unknown = endpoint with {Reasons="ROUTE_UNRESOLVED"};
            log.Check(BrowserObservation.Apply(source with {Links=new[] {ui,form,unknown}},true,new[] {request}).Links[1] == form,
                "unknown endpoint cannot resolve FORM ownership");
            log.Check(BrowserObservation.Apply(source with {Links=new[] {ui,form}},true,new[] {request}).Links[1] == form,
                "observed-only endpoint cannot resolve FORM ownership");
            var high = form with {Confidence=.99};
            log.Check(BrowserObservation.Apply(source with {Links=new[] {ui,high,endpoint}},true,new[] {request}).Links[1].Confidence == .99,
                "FORM repair never lowers a higher score");
        }
    }

    private static void CompositionResolutionTests(TestLog log)
    {
        const string code = "OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION";
        var ui = new ConfidenceLink("UI","Views/Home.cshtml:7","#dash-link-account-1",.45,"COMPOSITION_UNRESOLVED");
        var component = new ConfidenceLink("UNRESOLVED","lib/Bank.Core.dll:—",
            "DLL: Bank.Core!Bank.Core.ViewComponents.AccountSummaryViewComponent.InvokeAsync",.45,"DLL_METADATA, DLL_BODY_UNAVAILABLE, SOURCE_LINE_UNAVAILABLE");
        var endpoint = new ConfidenceLink("ENDPOINT","—","—",.94,"STATIC_ROUTE","GET","/accounts/{id:int}");
        var service = new ConfidenceLink("SERVICE","Service.cs:9","Read",.92,"STATIC_SERVICE");
        var request = new ObservedRequest("GET","/accounts/1");
        var source = new ConfidenceView(new[] {ui,component,endpoint,service},.45);
        var result = BrowserObservation.Apply(source,true,new[] {request});
        log.Check(result.Links[0].Confidence == .95 && result.Links[1].Confidence == .90 && result.Links[1].Reasons.Contains(code) && result.Confidence == .90,
            "trusted UI and matching request resolve DLL composition; chain remains minimum");
        log.Check(result.Links[1].Location == component.Location && result.Links[1].Symbol == component.Symbol && result.Links[3] == service,
            "composition resolution invents no source location or backend proof");
        var panel = new StackPanel(); ConfidenceRenderer.Render(panel,result);
        log.Check(panel.Children.OfType<StackPanel>().SelectMany(c=>c.Children.OfType<TextBlock>()).Any(t=>t.Text ==
            "bilesen kaynagi yok; tiklanan eleman ve istegi tarayicida goruldu"),"composition panel explains missing source");
        log.Check(ClickSummary.Counts(result,null,new HashSet<string>())[code] == 1,"composition summary counts click once");
        foreach (var requests in new[] {Array.Empty<ObservedRequest>(),new[] {request,request},new[] {request with {Path="/other"}},new[] {request with {Method="POST"}}})
        {
            var blocked = BrowserObservation.Apply(source,true,requests);
            log.Check(blocked.Links[1] == component && blocked.Confidence == .45,"UI alone/ambiguous/mismatch keeps DLL composition ceiling");
            if (requests.Length == 1) log.Check(blocked.Mismatch,"composition mismatch remains visible");
        }
        log.Check(BrowserObservation.Apply(source,false,new[] {request}).Links[1] == component,"request alone cannot resolve composition");
        foreach (var other in new[] {component with {Symbol="DLL: Bank.Core!Bank.Core.Services.AccountService.Read"},
            component with {Reasons="ROUTE_UNRESOLVED"},component with {Reasons=component.Reasons+", SERVICE_UNRESOLVED"},
            component with {Kind="SERVICE"},component with {Reasons="DLL_METADATA, SOURCE_LINE_UNAVAILABLE"}})
            log.Check(BrowserObservation.Apply(source with {Links=new[] {ui,other,endpoint,service}},true,new[] {request}).Links[1] == other,
                "unrelated or mixed DLL ceiling survives composition observation " + other.Kind + other.Reasons);
        foreach (var symbol in new[] {"DLL: Bank.Core!Bank.Core.TagHelpers.AccountTagHelper.Process","DLL: Bank.Core!partial /Views/Shared/_Account.cshtml"})
            log.Check(BrowserObservation.Apply(source with {Links=new[] {ui,component with {Symbol=symbol,Reasons="DLL_COMPONENT_BODY_UNAVAILABLE, COMPOSITION_UNRESOLVED"},endpoint,service}},true,new[] {request}).Links[1].Confidence == .90,
                "component category can resolve " + symbol);
        foreach (var badEndpoint in new[] {endpoint with {Route=null},endpoint with {Reasons="ROUTE_UNRESOLVED"}})
            log.Check(BrowserObservation.Apply(source with {Links=new[] {ui,component,badEndpoint,service}},true,new[] {request}).Links[1] == component,
                "missing/unresolved static route never resolves composition");
        log.Check(BrowserObservation.Apply(source with {Links=new[] {component,endpoint,service}},true,new[] {request}).Links[0] == component,
            "trusted flag without UI link cannot resolve composition");
        var lower = service with {Confidence=.65};
        log.Check(BrowserObservation.Apply(source with {Links=new[] {ui,component,endpoint,lower}},true,new[] {request}).Confidence == .65,
            "next genuine lower backend link remains chain ceiling");
    }

    private static void ActionResolutionTests(TestLog log)
    {
        var endpoint = new ConfidenceLink("ENDPOINT","—","—",.94,"STATIC_ROUTE","POST","/save/{id:int}");
        var request = new ObservedRequest("POST","/save/12");
        foreach (var reason in new[] {"TAG_HELPER_OUTPUT_MAY_REWRITE","TAG_HELPER_ACTION_ATTRIBUTE_BOUND","ANCHOR_TAGHELPER_UNVERIFIED","FORM_SUBMIT_TAGHELPER_UNVERIFIED"})
        {
            var action = new ConfidenceLink("ACTION","—","—",reason == "TAG_HELPER_ACTION_ATTRIBUTE_BOUND" ? 0 : .65,"NATIVE_FORM_SUBMIT_TAG_HELPER, "+reason);
            var source = new ConfidenceView(new[] {action,endpoint},action.Confidence);
            var result = BrowserObservation.Apply(source,false,new[] {request});
            log.Check(result.Links[0].Confidence == .95 && result.Links[0].Reasons == "OBSERVED_REQUEST_RESOLVES_ACTION", "observed route resolves ACTION " + reason);
            foreach (var requests in new[] {Array.Empty<ObservedRequest>(),new[] {request,request},new[] {request with {Method="GET"}},new[] {request with {Path="/other"}}})
            {
                var unchanged = BrowserObservation.Apply(source,false,requests).Links[0];
                log.Check(unchanged.Confidence == action.Confidence && !unchanged.Reasons.Contains("OBSERVED_REQUEST_RESOLVES_ACTION"),"no ACTION repair without unique matching request " + reason);
            }
            foreach (var other in new[] {"SCRIPT_MARKUP_CONDITIONAL","ROUTE_CONSTRAINT_UNVERIFIED","MULTIPLE_HANDLERS","UNKNOWN_CAP"})
            {
                var limited = action with {Reasons=action.Reasons+", "+other};
                var blocked = source with {Links=new[] {limited,endpoint},Confidence=limited.Confidence};
                log.Check(BrowserObservation.Apply(blocked,false,new[] {request}).Links[0] == limited,"other ACTION ceiling survives " + other);
            }
        }
        var uncertain = new ConfidenceLink("ACTION","—","—",.65,"SCRIPT_MARKUP_CONDITIONAL");
        var panel = new StackPanel(); var view = new ConfidenceView(new[] {endpoint,uncertain,endpoint},.65);
        ConfidenceRenderer.Render(panel,view);
        var cards = panel.Children.OfType<StackPanel>().ToArray();
        log.Check(cards[0].Opacity == 1 && cards[1].Opacity == 1 && cards[2].Opacity == .5 && cards[2].Children.OfType<TextBlock>().Any(t=>t.Text == "bu halka onceki belirsiz halkaya bagli"),"downstream cards dim with dependency note");
        log.Check(((TextBlock)panel.Children[0]).FontSize >= 20 && view.Links[2].Confidence == .94,"large chain label and unchanged downstream value");
        var counters = ClickSummary.Counts(view,null,new HashSet<string>{"SCRIPT_MARKUP_CONDITIONAL"});
        log.Check(counters["HALKA_ENDPOINT_GE_090"] == 2 && counters["INCELE"] == 1 && counters["TAVAN_SCRIPT_MARKUP_CONDITIONAL"] == 1 && counters["ARAMA_BASARISIZ"] == 1,"summary counts rings and public ceilings without source strings");
        log.Check(!JsonSerializer.Serialize(counters).Contains("/save"),"summary never exports route");
    }

    private static void ObservationTests(TestLog log)
    {
        var ui = new ConfidenceLink("UI", "—:—", "—", .4, "DLL_COMPONENT_BODY_UNAVAILABLE");
        var endpoint = new ConfidenceLink("ENDPOINT", "page.cshtml:3", "POST /save/{id:int}", .8, "STATIC_ROUTE", "POST", "/save/{id:int}");
        var service = new ConfidenceLink("SERVICE", "Service.cs:4", "Save", .7, "STATIC_SERVICE");
        var source = new ConfidenceView(new[] { ui, endpoint, service }, .4);
        var matching = new[] { new ObservedRequest("POST", "/save/12") };
        var observed = BrowserObservation.Apply(source, true, matching);
        log.Check(observed.Links[0].Confidence == .95 && observed.Links[0].Observed && observed.Links[0].Location.Contains("derlenmis bilesen"), "observed compiled UI has honest unknown source");
        log.Check(observed.Links[1].Confidence == .95 && observed.Links[1].Observed, "matching method and constrained route observed");
        log.Check(observed.Links[2] == service && observed.Confidence == .7, "service stays static; chain is minimum");
        log.Check(source.Links[0].Confidence == .4 && source.Links[1].Confidence == .8, "observations never mutate static source");
        foreach (var unresolved in new[] { "DLL_BODY_UNAVAILABLE", "EF_METHOD_EFFECTS_UNVERIFIED" })
        {
            var unknown = new ConfidenceLink("UNRESOLVED", "library.dll:—", "—", .45, unresolved);
            var withUnknown = new ConfidenceView(new[] { ui, endpoint, unknown }, .4);
            var raised = BrowserObservation.Apply(withUnknown, true, matching);
            log.Check(raised.Links[0].Confidence == .95 && raised.Links[1].Confidence == .95 && raised.Links[2] == unknown && raised.Confidence == .45,
                "live UI and request leave unrelated unresolved link untouched " + unresolved);
        }
        var hiddenCap = BrowserObservation.Apply(source with { Confidence = .2 }, true, matching);
        log.Check(hiddenCap.Confidence == .2 && hiddenCap.Links.Any(l => l.Reasons == "STATIC_CHAIN_LIMIT"), "unrepresented static chain limit remains a visible weakest link");
        foreach (var request in new[] { new ObservedRequest("GET", "/save/12"), new ObservedRequest("POST", "/elsewhere"), new ObservedRequest("POST", "/save/no-number") })
        {
            var mismatch = BrowserObservation.Apply(source, true, new[] { request });
            var panel = new StackPanel(); ConfidenceRenderer.Render(panel, mismatch);
            log.Check(mismatch.Confidence <= .50 && mismatch.Mismatch && mismatch.ReviewRequired, "mismatch cap and review " + request.Method + request.Path);
            log.Check(panel.Children.OfType<Border>().Any(b => b.BorderBrush == Brushes.Red && ((TextBlock)b.Child).Text.Contains("INCELE:")), "mismatch red border and warning");
            log.Check(mismatch.Links.Any(l => l.Symbol == request.Method + " " + request.Path), "mismatch shows observed method path");
            log.Check(mismatch.Links.Any(l => l.Kind == "ENDPOINT" && l.Observed), "mismatched observed endpoint keeps observation badge");
        }
        foreach (var count in new[] { 2, 3 })
        {
            var ambiguous = BrowserObservation.Apply(source, false, Enumerable.Repeat(matching[0], count).ToArray());
            log.Check(ambiguous.Links[1].Confidence == endpoint.Confidence && ambiguous.Links[0].Reasons.Contains("OBSERVED_REQUEST_AMBIGUOUS"), "multiple requests never boost " + count);
        }
        log.Check(BrowserObservation.Apply(source, false, Array.Empty<ObservedRequest>()).Links.SequenceEqual(source.Links), "no trusted UI and zero requests leaves static links");
        var high = new ConfidenceView(new[] { ui with { Confidence = .99 }, endpoint with { Confidence = .98 } }, .98);
        log.Check(BrowserObservation.Apply(high, true, matching).Confidence == .98, "observation never lowers higher static scores");
        foreach (var reason in new[] { "SAYFA_ESLESMEDI", "TRACE_MAP_SOURCE_CHANGED", "TRACE_MAP_MULTIPLE_CANDIDATES", "TRACE_MAP_LINK_INVALID" })
        {
            var bad = source with { Links = new[] { ui with { Reasons = reason } } };
            log.Check(BrowserObservation.Apply(bad, true, matching) == bad, "observation cannot repair " + reason);
        }
        var action = new ConfidenceLink("WEB_ACTION", "Controller.cs:7", "Save", .94, "STATIC_ACTION", "POST", "/save/{id:int}");
        var dllAction = new ConfidenceLink("WEB_ACTION", "compiled.dll:—", "Save", .94, "DLL_METADATA");
        var withDll = source with { Links = new[] { ui, endpoint, action, dllAction } };
        var dllObserved = BrowserObservation.Apply(withDll, true, matching);
        log.Check(dllObserved.Links[1].Confidence == .95 && dllObserved.Links[2] == action && dllObserved.Links[3] == dllAction,
            "route-less DLL action stays static without blocking observed endpoint");
        foreach (var request in new[] { new ObservedRequest("GET", "/save/12"), new ObservedRequest("POST", "/elsewhere") })
            log.Check(BrowserObservation.Apply(withDll, true, new[] { request }).Mismatch,
                "route-less DLL cannot hide known endpoint mismatch " + request.Method + request.Path);
        foreach (var reason in new[] { "ROUTE_UNRESOLVED", "ROUTE_CONSTRAINT_UNVERIFIED" })
        {
            var unresolvedRoute = endpoint with { Route = "/{unresolved}", Reasons = reason };
            var unresolvedView = new ConfidenceView(new[] { ui, unresolvedRoute }, .4);
            var result = BrowserObservation.Apply(unresolvedView, true, new[] { new ObservedRequest("POST", "/synthetic") });
            log.Check(result.Links[1] == unresolvedRoute && !result.Mismatch,
                "unresolved placeholder is neither a route match nor a mismatch " + reason);
        }
        foreach (var partial in new[] { action with { Method = null }, action with { Route = null } })
            log.Check(BrowserObservation.Apply(source with { Links = new[] { ui, endpoint, partial } }, true, matching).Links[1].Confidence == .8,
                "partial action route metadata blocks endpoint boost");
        var tail = new[] { action, service };
        var noEndpoint = new ConfidenceView(new[] { ui }, .4) { Continuations = new[] { tail } };
        var joined = BrowserObservation.Apply(noEndpoint, true, matching);
        log.Check(joined.Links.Count == 4 && joined.Links[1].Confidence == .89 && joined.Links[1].Reasons.Contains("JOINED_BY_OBSERVED_ROUTE"), "unique observed route joins static tail at yellow bridge");
        log.Check(joined.Links[2] == action && joined.Links[3] == service && joined.Confidence == .7, "joined backend scores stay static");
        foreach (var tails in new IReadOnlyList<IReadOnlyList<ConfidenceLink>>[] { new[] { tail, tail }, new[] { tail, new[] { action with { Location = "Other.cs:9" }, service } }, Array.Empty<IReadOnlyList<ConfidenceLink>>() })
        {
            var noJoin = BrowserObservation.Apply(noEndpoint with { Continuations = tails }, true, matching);
            log.Check(noJoin.Links.Count == 2 && noJoin.Links[1].Kind == "ENDPOINT (gozlendi)" && !noJoin.Links[1].Reasons.Contains("JOINED"), "nonunique or absent route does not join backend");
        }
        foreach (var route in new[] { "/save/{id:unknown}", "/save/{*rest}", "/save/{id?}", "/save/{id:int}/extra" })
            log.Check(!BrowserObservation.RouteMatches(endpoint with { Route = route }, matching[0]), "unsupported route fails closed " + route);
        foreach (var route in new[] { "/save/{id:unknown}", "/save/{*rest}" })
        {
            var unsupported = source with { Links = new[] { ui, endpoint with { Route = route } } };
            var result = BrowserObservation.Apply(unsupported, true, matching);
            log.Check(result.Links[1].Confidence == .8 && !result.Mismatch, "unknown route grammar never claims mismatch or boost " + route);
            var incomplete = noEndpoint with { Continuations = new[] { tail, new[] { action with { Route = route }, service } } };
            log.Check(BrowserObservation.Apply(incomplete, true, matching).Links.Count == 2, "unknown competing route blocks a purported unique join " + route);
        }
        foreach (var context in new[] { "Fetch", "XmlHttpRequest", "Document" })
        {
            var collector = new BrowserObservation();
            var origin = new Uri("http://127.0.0.1:1234/home");
            collector.Record(900, "POST", "http://127.0.0.1:1234/before", context);
            collector.Record(999, "POST", "http://127.0.0.1:1234/poll", context);
            collector.Record(1100, "POST", "http://127.0.0.1:1234/save/12?SYNTHETIC_PRIVATE_QUERY=hidden", context);
            collector.Record(3000, "POST", "http://127.0.0.1:1234/late", context);
            collector.Record(1500, "GET", "http://127.0.0.1:9999/cross-origin", context);
            collector.Record(1500, "GET", "http://127.0.0.1:1234/app.js?private=hidden", context);
            var requests = collector.Requests(1000, origin);
            log.Check(requests.Count == 1 && requests[0] == (matching[0] with {Context=context}), "request start window origin and asset filter " + context);
            log.Check(!JsonSerializer.Serialize(requests).Contains("hidden") && !JsonSerializer.Serialize(requests).Contains("?"), "query excluded " + context);
        }
        using var spoof = JsonDocument.Parse("{\"key\":\"forged\"}");
        using var noKey = JsonDocument.Parse("{}");
        var guard = new BrowserObservation();
        log.Check(!guard.Authenticates(spoof.RootElement) && !guard.Authenticates(noKey.RootElement), "page cannot forge authenticated capture messages");
        JsonDocument Capture(string page = "/home", string eventName = "click", long? started = null) => JsonDocument.Parse(JsonSerializer.Serialize(new {
            key = guard.Key, page, selector = "#save", @event = eventName, started = started ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), observed = true
        }));
        using var good = Capture();
        log.Check(guard.ReadClick(good.RootElement, "http://127.0.0.1:1234/home")?.UiObserved == true, "authenticated exact page click accepted");
        foreach (var page in new[] { "/other", "/home/child" })
        {
            using var badPage = Capture(page);
            log.Check(guard.ReadClick(badPage.RootElement, "http://127.0.0.1:1234/home") is null, "different page cannot boost UI " + page);
        }
        foreach (var start in new[] { DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 3000, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 3000 })
        {
            using var replay = Capture(started:start);
            log.Check(guard.ReadClick(replay.RootElement, "http://127.0.0.1:1234/home") is null, "stale or future capture rejected");
        }
        foreach (var eventName in new[] { "submit", "change", "dblclick" })
        {
            using var nonClick = Capture(eventName:eventName);
            log.Check(guard.ReadClick(nonClick.RootElement, "http://127.0.0.1:1234/home")?.UiObserved == false, "nonclick never raises UI " + eventName);
        }
        foreach (var wrongSource in new[] { "file:///home", "about:blank" })
            log.Check(guard.ReadClick(good.RootElement, wrongSource) is null, "non-HTTP source rejected " + wrongSource);
        foreach (var context in new[] { "Image", "Script", "Stylesheet", "Other" })
        {
            var ignored = new BrowserObservation();
            ignored.Record(1100, "GET", "http://127.0.0.1:1234/save/12", context);
            log.Check(ignored.Requests(1000,new Uri("http://127.0.0.1:1234/home")).Count == 0, "noncandidate resource excluded " + context);
        }
        var badges = new StackPanel(); ConfidenceRenderer.Render(badges, observed);
        log.Check(badges.Children.OfType<StackPanel>().Count(c => c.Children.OfType<TextBlock>().Any(t => t.Text == "gozlendi")) == 2, "only observed UI endpoint have badges");
        foreach (var evidenceClass in new[] { "CONFIRMED", "OBSERVED" })
        {
            using var wrong = JsonDocument.Parse("{\"evidenceClass\":\"" + evidenceClass + "\"}");
            log.Check(ConfidenceView.Parse(wrong.RootElement).Confidence == 0, "observation channel rejects " + evidenceClass);
        }
    }
}
