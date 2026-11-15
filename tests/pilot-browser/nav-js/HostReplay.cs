using System.Reflection;
using System.Text.Json;
using Trace.Browser.Trace;

namespace NavJsReplay;
internal static class HostReplay
{
    static readonly List<object> Rows = [];
    static int Failures, Wrong;
    static void Check(string name, bool expected, bool actual, string reason)
    {
        if (expected != actual) Failures++;
        if (!expected && actual) Wrong++;
        Rows.Add(new { name, expected, actual, passed = expected == actual, reason });
    }
    [STAThread] static int Main(string[] args)
    {
        if (args.Contains("--native")) return Live.Run();
        foreach (var (name, code, type, expected) in new[] {
            ("href", "location.href='/target'", "click", true),
            ("window href", "window.location.href = '/target';", "click", true),
            ("assign", "location.assign('/target')", "click", true),
            ("replace", "window.location.replace('/target');", "click", true),
            ("window setter", "window.location = '/target'", "click", true),
            ("select query", "location.href='/target?type='+this.value", "change", true),
            ("same-path query", "location.href='/fixture?type='+this.value", "change", true),
            ("timer", "setTimeout(()=>location.href='/target',0)", "click", false),
            ("promise", "Promise.resolve().then(()=>location.href='/target')", "click", false),
            ("popup", "window.open('/target')", "click", false),
            ("iframe", "frames[0].location.href='/target'", "click", false),
            ("pushState", "history.pushState(null,'','/target')", "click", false),
            ("replaceState", "history.replaceState(null,'','/target')", "click", false),
            ("reload", "location.reload()", "click", false),
            ("hash", "location.href='#target'", "click", false),
            ("same-url expression", "location.href=location.href", "click", false),
            ("eval", "eval(\"location.href='/target'\")", "click", false),
            ("Function", "Function(\"location.href='/target'\")()", "click", false),
            ("proxy", "new Proxy(location,{}).href='/target'", "click", false),
            ("realm setter", "frames[0].location.assign('/target')", "click", false),
            ("conditional", "if(true)location.href='/target'", "click", false),
            ("two statements", "location.href='/target';window.x=1", "click", false),
            ("coercion", "location.href='/target?type='+object", "change", false),
            ("click value", "location.href='/target?type='+this.value", "click", false),
            ("dynamic path", "location.href='/target/'+this.value", "change", false),
            ("query literal", "location.href='/target?token=fixture'", "click", false),
            ("assign close missing", "location.assign('/target'", "click", false),
            ("extra close", "location.href='/target')", "click", false),
            ("dot segment", "location.href='/target/../other'", "click", false),
            ("cross origin", "location.href='https://example.invalid/target'", "click", false),
            ("delegated jQuery", "location.href='/accounts/'+$(this).data('id')", "click", false) })
            Check("grammar " + name, expected, NavigationJsGrammar.Parse(code, type) is not null, "SOURCE_STATEMENT_GRAMMAR");

        foreach (var scenario in new[] { "native", "select", "timer", "second interaction", "popup", "iframe", "pushState", "reload", "hash", "same URL", "beforeunload cancelled",
            "Proxy location", "borrowed realm", "eval", "Function", "synthetic select", "missing seal", "missing sentinel", "wrong event", "nested", "epoch", "gap", "wrong root", "wrong instance", "wrong token", "untrusted", "source absent", "stale doc", "stale epoch", "duplicate entry",
            "wrong script", "wrong line", "async parent", "async parentId", "multiple frames", "missing stack", "wrong reason", "wrong frame", "wrong loader", "wrong path", "wrong method", "duplicate document", "redirect target", "same path different query" })
            Run(scenario);
        Console.WriteLine(JsonSerializer.Serialize(new { layer = "SOURCE_LINKED_HOST_REPLAY", tests = Rows.Count, pass = Rows.Count - Failures, fail = Failures, wrongConfirmed = Wrong, rows = Rows }));
        return Failures == 0 && Wrong == 0 ? 0 : 1;
    }
    static void Run(string scenario)
    {
        var cap = HostCapability.CreateForTest();
        var type = scenario is "select" or "synthetic select" or "same path different query" ? "change" : "click";
        var a = ExecutionAuthority.Create(cap, true, type);
        const string doc = "0123456789abcdef0123456789abcdef";
        var key = a.ArmKeyForScript;
        a.AcceptAck($"ACK|{doc}|0|TXCE|{cap.Mac($"ack|{a.ArmId}|{key}|{doc}|0|TXCE")}");
        var seq = 0; var trust = scenario is "untrusted" or "synthetic select" ? "0" : "1";
        void A2(string body) => a.OnMessage($"TRACEX1|{a.ArmId}|{key}|{doc}|0|{++seq}|{body}");
        var occurrence = scenario == "missing sentinel" ? "0|0" : type == "change" ? "3|3" : "1|1";
        if (type == "change") { A2("SENTINEL|1|1|keydown"); A2("SENTINEL|2|2|input"); A2("SENTINEL|3|3|change"); A2("SELECT|1|1|keydown|2|2|3|3|1"); }
        if (scenario != "missing sentinel" && type != "change") A2("SENTINEL|1|1|" + type);
        A2($"ROOT|1|1|{type}|{trust}|{(scenario == "nested" ? "1" : "0")}|1|0|ELEMENT|button|0|{occurrence}");
        A2($"BIND|1|1|{type}|{trust}|1|{occurrence}");
        if (scenario != "missing seal") A2("SEAL|1|SEALED|0|1|0|0|0|0|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
        if (scenario == "epoch") A2("EPOCH|1");
        var stream = new NavigationCausalityStream(a);
        typeof(NavigationJsStream).GetProperty("Enabled", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(stream.Js, true);
        var token = new string('a', 32);
        var path = scenario is "same path different query" or "same URL" ? "/fixture" : "/target";
        var site = new NavigationJsSite(token, new string('b', 64), "href", "location", path, "SCRIPT", 1, 1, type);
        stream.Js.Sites.Add(token, site);
        stream.Js.OriginVerified = scenario != "source absent";
        string Entry(int n = 1) => $"TRACENJ1|{a.ArmId}|{key}|{(scenario == "stale doc" ? new string('e', 32) : doc)}|{(scenario == "stale epoch" ? "1" : "0")}|{n}|ENTRY|{(scenario == "wrong token" ? new string('d', 32) : token)}|{(scenario == "wrong root" ? "2" : "1")}|{(type == "change" ? "3" : "1")}|{(scenario == "wrong instance" ? "2" : type == "change" ? "3" : "1")}|{(scenario == "wrong event" ? "submit" : type)}|1";
        // Unsupported/delayed/dynamic functions never receive a host breakpoint.
        if (scenario is not ("timer" or "Proxy location" or "borrowed realm" or "eval" or "Function" or "pushState" or "reload" or "hash")) stream.OnMessage(Entry(scenario == "gap" ? 2 : 1));
        if (scenario == "duplicate entry") stream.OnMessage(Entry());
        if (scenario == "second interaction") stream.OnMessage($"TRACENJ1|{a.ArmId}|{key}|{doc}|0|2|CANCEL");
        // A page message without the private per-arm key has no authority.
        stream.OnMessage($"TRACENJ1|{a.ArmId}|{new string('0', 64)}|{doc}|0|1|ENTRY");
        var nav = stream.Evaluate(a.Evaluate());
        var v = new NavigationCdpVerifier();
        var w = new NavigationCdpWindow { MainFrameId = "MAIN", InitialLoaderId = "OLD", CommittedLoaderId = "NEW", Closed = true,
            OriginDigest = v.Digest("navo\0", "http://localhost:5000"), InitialUrlDigest = v.Digest("navu\0", "http://localhost:5000/fixture") };
        void Feed(string kind, object value) => typeof(NavigationCdpVerifier).GetMethod("Parse", BindingFlags.Instance | BindingFlags.NonPublic)!.Invoke(v, [w, JsonSerializer.Serialize(value), kind]);
        var target = "http://localhost:5000" + (scenario == "same URL" ? "/fixture" : path) + (scenario == "same path different query" ? "?type=fixture" : "");
        Feed("reason", new { frameId = "MAIN", reason = scenario == "wrong reason" ? "reload" : "scriptInitiated", url = target });
        var frames = new List<object> { new { scriptId = scenario == "wrong script" ? "OTHER" : "SCRIPT", lineNumber = scenario == "wrong line" ? 2 : 1, columnNumber = 0 } };
        if (scenario == "multiple frames") frames.Add(new { scriptId = "OTHER", lineNumber = 1, columnNumber = 0 });
        var stack = new Dictionary<string, object> { ["callFrames"] = frames };
        if (scenario == "async parent") stack["parent"] = new { callFrames = Array.Empty<object>() };
        if (scenario == "async parentId") stack["parentId"] = new { id = "async" };
        var initiator = new Dictionary<string, object> { ["type"] = "script" };
        if (scenario != "missing stack") initiator["stack"] = stack;
        void Request(string id) => Feed("request", new { requestId = id, frameId = scenario == "iframe" || scenario == "wrong frame" ? "CHILD" : "MAIN", loaderId = scenario == "wrong loader" ? "OTHER" : "NEW", type = "Document",
            request = new { method = scenario == "wrong method" ? "POST" : "GET", url = scenario == "wrong path" ? "http://localhost:5000/other" : target }, initiator });
        if (scenario != "beforeunload cancelled") Request("r1"); else w.CommittedLoaderId = null;
        if (scenario == "duplicate document") Request("r2");
        if (scenario == "popup") Feed("windowOpen", new { });
        if (scenario == "redirect target") nav = nav with { Facts = nav.Facts.Select(f => f with { Path = "/other" }).ToArray() };
        var final = nav.BindBrowser(v.Evaluate(w, nav));
        Check(scenario, scenario is "native" or "select" or "same path different query", final.State == "CONFIRMED", final.Reason);
        if (final.State != "CONFIRMED" && final.Facts.Any(f => f.Method is not null || f.Path is not null)) { Failures++; }
    }
}
