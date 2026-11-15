using System.Reflection;
using System.Text.Json;
using System.Diagnostics;
using Trace.Browser.Trace;

namespace Audit;
internal static partial class Program
{
    static readonly List<object> Results = [];
    static int Violations;
    [STAThread]
    static int Main(string[] args)
    {
        if (args.Contains("--live")) { ValueOnly=args.Contains("--value-only");return LiveMain(); }
        if (args.Contains("--delta")) { Delta(); Console.WriteLine(JsonSerializer.Serialize(new { candidate = "SOURCE_LINKED_FIXTURE", results = Results, violations = Violations })); return Violations == 0 ? 0 : 1; }
        HostAttacks().GetAwaiter().GetResult();
        Console.WriteLine(JsonSerializer.Serialize(new { candidate = "SOURCE_LINKED_FIXTURE", results = Results, wrongVerified = Violations }));
        // A successful audit probe may reproduce a defect. Results retain its count.
        return 0;
    }
    static void Result(string name, string expected, string actual)
    {
        var ok = expected == actual;
        if (!ok) Violations++;
        Results.Add(new { name, expected, actual, ok });
    }
    static NavigationCausalityEvidence Claim() => new("CONFIRMED", NavigationStatus.Confirmed, "fixture-arm", "fixture-doc:0",
        [new NavigationFact("fixture-arm:1", 1, NavigationStatus.Confirmed, "LINK_NAV", "GET", "/target", null, null)]);
    static NavigationCdpWindow Window(NavigationCdpVerifier v)
    {
        var w = new NavigationCdpWindow { MainFrameId = "MAIN", InitialLoaderId = "OLD", OriginDigest = v.Digest("navo\0", "http://localhost:5000") };
        Parse(v, w, "reason", new { frameId = "MAIN", reason = "anchorClick", url = "http://localhost:5000/target" });
        Request(v, w, "r1", "NEW", "other");
        Parse(v, w, "committed", new { frame = new { id = "MAIN", loaderId = "NEW" } });
        w.Closed = true;
        return w;
    }
    static void Parse(NavigationCdpVerifier v, NavigationCdpWindow w, string kind, object o) =>
        typeof(NavigationCdpVerifier).GetMethod("Parse", BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(v, [w, JsonSerializer.Serialize(o), kind]);
    static void Request(NavigationCdpVerifier v, NavigationCdpWindow w, string id, string loader, string? initiator, string path = "/target", string frame = "MAIN", bool redirect = false)
    {
        var o = new Dictionary<string, object?> { ["requestId"] = id, ["type"] = "Document", ["frameId"] = frame, ["loaderId"] = loader,
            ["request"] = new { method = "GET", url = "http://localhost:5000" + path }, ["initiator"] = new { type = initiator } };
        if (redirect) o["redirectResponse"] = new { status = 302 };
        Parse(v, w, "request", o);
    }
    static async Task HostAttacks()
    {
        var v = new NavigationCdpVerifier();
        Result("positive native link", "VERIFIED", v.Evaluate(Window(v), Claim()).State);
        var mutations = new (string Name, Action<NavigationCdpWindow> Mutate)[] {
            ("script initiator after prior native reason", w => { w.Documents.Clear(); Request(v,w,"r1","NEW","script"); }),
            ("missing initiator", w => { w.Documents.Clear(); Request(v,w,"r1","NEW",null); }),
            ("two identical navigation requests", w => Request(v,w,"r2","NEW","other")),
            ("conflicting duplicate plus clean matching request", w => { Request(v,w,"r1","NEW","script"); Request(v,w,"r2","NEW","other"); }),
            ("iframe navigation", w => { w.Documents.Clear(); Request(v,w,"r1","NEW","other",frame:"CHILD"); }),
            ("history pushState or hash no loader commit", w => w.CommittedLoaderId=null),
            ("about blank no HTTP request", w => w.Documents.Clear()),
            ("new tab", w => Parse(v,w,"windowOpen",new {})),
            ("same URL reload script initiator", w => { w.Documents.Clear(); Request(v,w,"r1","NEW","script"); }),
            ("superseded arm", w => w.Superseded=true),
            ("stale loader", w => { w.Documents.Clear(); Request(v,w,"r1","OLD","other"); }),
            ("canceled navigation no commit", w => { w.CommittedLoaderId=null; w.Closed=false; }),
            ("evidence overflow", w => w.Overflow=true)
        };
        foreach (var (name, mutate) in mutations) { var w=Window(v); mutate(w); Result(name,"UNVERIFIED",v.Evaluate(w,Claim()).State); }
        var formWindow=Window(v);formWindow.Requested.Clear();formWindow.Documents.Clear();
        Parse(v,formWindow,"reason",new {frameId="MAIN",reason="formSubmissionGet",url="http://localhost:5000/target"});
        Request(v,formWindow,"form-script","NEW","script");
        var formClaim=Claim() with {Facts=[new NavigationFact("fixture-arm:1",1,NavigationStatus.Confirmed,"FORM_NATIVE","GET","/target",null,null)]};
        Result("form reason followed by JS location", "UNVERIFIED", v.Evaluate(formWindow,formClaim).State);
        var timerWindow=Window(v);timerWindow.Requested.Clear();
        Result("late timer script without native reason", "UNVERIFIED", v.Evaluate(timerWindow,Claim()).State);
        var redirectWindow=Window(v); Request(v,redirectWindow,"r1","NEW","other","/redirect-final",redirect:true);
        Result("redirect preserves only initial route", "VERIFIED", v.Evaluate(redirectWindow,Claim()).State);
        var timeoutWindow=new NavigationCdpWindow { MainFrameId="MAIN", InitialLoaderId="OLD" };
        var sw=Stopwatch.StartNew(); await v.CloseAsync(timeoutWindow); sw.Stop();
        Result("renderer gone CloseAsync bounded", "UNVERIFIED", v.Evaluate(timeoutWindow,Claim()).State);
        Results.Add(new { name="CloseAsync elapsed", milliseconds=sw.ElapsedMilliseconds, bounded=sw.ElapsedMilliseconds<7000 });
        var cap=HostCapability.CreateForTest();var authority=Authority(cap);
        var a2seq=0;var (doc,epoch)=authority.AckIdentity;
        void A2(string payload)=>authority.OnMessage($"TRACEX1|{authority.ArmId}|{authority.ArmKeyForScript}|{doc}|{epoch}|{++a2seq}|{payload}");
        A2("SENTINEL|1|1|click");A2("ROOT|1|1|click|1|0|6|0|ELEMENT|a|1|1|1");
        A2("BIND|1|1|click|1|1|1|1");A2("EXEC|1|1|1|7|0|LINKED_EXACT|1|BUBBLING|ACTIVE|1|1|1");
        A2("SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
        Result("real A2 host sealed root", "CONFIRMED", authority.Evaluate().RuntimeHandlerExecution);
        const string fields="LINK_NAV|1|0|1|0|1|0|1|/target|0|1|0|0|0|-|-|-|-|-|-|-|-|-|-|-|-|-|-|-";
        NavigationCausalityStream Stream(int start) {
            var s=new NavigationCausalityStream(authority);
            foreach(var payload in new[]{"BEGIN|LINK_NAV|1|0","FACT|"+fields,"END|1"})
                s.OnMessage($"TRACEN2|{authority.ArmId}|{authority.ArmKeyForScript}|{doc}|{epoch}|{start++}|{payload}");
            return s;
        }
        Result("real host valid witness stream", "CONFIRMED", Stream(1).Evaluate(authority.Evaluate()).State);
        Result("real host second-arm sequence 4 refuses valid fact", NavigationStatus.Gap, Stream(4).Evaluate(authority.Evaluate()).Reason);
        var cancelled=Stream(1);cancelled.OnMessage($"TRACEN2|{authority.ArmId}|{authority.ArmKeyForScript}|{doc}|{epoch}|4|CANCEL|LINK_NAV");
        Result("real host authenticated CANCEL correction", "UNVERIFIED", cancelled.Evaluate(authority.Evaluate()).State);
    }
    static ExecutionAuthority Authority(HostCapability cap, string eventType = "click")
    {
        var a=ExecutionAuthority.Create(cap,true,eventType);
        const string doc="0123456789abcdef0123456789abcdef";
        var ack=$"ACK|{doc}|0|TXCE|{cap.Mac($"ack|{a.ArmId}|{a.ArmKeyForScript}|{doc}|0|TXCE")}";
        if(!a.AcceptAck(ack)) throw new Exception("AUDIT_ACK_FAILED");
        return a;
    }
}
