using System.Reflection;
using System.Text.Json;
using Trace.Browser.Trace;

internal static class Audit {
    static readonly List<object> Rows=[];
    static int Failures, Wrong;
    static void Add(string name,bool expected,NavigationCausalityEvidence final,NavigationCdpEvidence browser) {
        bool actual=final.State=="CONFIRMED" && browser.VerifiedCount==1;
        if(actual!=expected) Failures++;
        if(!expected&&actual) Wrong++;
        Rows.Add(new{name,expected,actual,passed=expected==actual,state=final.State,reason=final.Reason,browserReason=browser.Reason,
          cleared=final.State=="CONFIRMED"||final.Facts.All(f=>f.Method is null&&f.Path is null)});
    }
    static void Replay(JsonElement row,string type,string mutation="") {
        var cap=HostCapability.CreateForTest(); var a=ExecutionAuthority.Create(cap,true,type);
        const string doc="0123456789abcdef0123456789abcdef";
        string key=a.ArmKeyForScript;
        a.AcceptAck($"ACK|{doc}|0|TXCE|{cap.Mac($"ack|{a.ArmId}|{key}|{doc}|0|TXCE")}");
        var stream=new NavigationCausalityStream(a);
        typeof(NavigationJsStream).GetProperty("Enabled",BindingFlags.Instance|BindingFlags.NonPublic)!.SetValue(stream.Js,true);
        string token=""; int seq=0;
        foreach(var m in row.GetProperty("messages").EnumerateArray()) {
            string payload=m.GetProperty("payload").GetString()!;
            if(m.GetProperty("kind").GetString()=="a2") {
                if(mutation=="missing seal" && payload.StartsWith("SEAL|")) continue;
                if(mutation=="missing SELECT" && payload.StartsWith("SELECT|")) continue;
                if(mutation=="missing ROOT" && payload.StartsWith("ROOT|")) continue;
                if(mutation=="missing BIND" && payload.StartsWith("BIND|")) continue;
                if(mutation=="missing SENTINEL" && payload.StartsWith("SENTINEL|")) continue;
                if(payload.StartsWith("ROOT|") && mutation is "untrusted root" or "nested root") {
                    var parts=payload.Split('|'); parts[mutation=="untrusted root"?4:5]="1";
                    if(mutation=="untrusted root")parts[4]="0"; payload=string.Join('|',parts);
                }
                a.OnMessage($"TRACEX1|{a.ArmId}|{key}|{doc}|0|{++seq}|{payload}");
            } else {
                if(payload.StartsWith("ENTRY|")) {
                    token=payload.Split('|')[1];
                    stream.Js.Sites[token]=new NavigationJsSite(token,new string('b',64),"href","location","/target","SCRIPT",1,1,type);
                    stream.Js.OriginVerified=mutation!="missing source";
                }
                var fields=payload.Split('|');
                int changed=mutation switch {"wrong token"=>1,"wrong root"=>2,"wrong event identity"=>3,"wrong occurrence"=>4,"wrong event type"=>5,"bad primitive flag"=>6,_=>-1};
                if(changed>=0) { fields[changed]=changed==1?new string('d',32):changed==5?"click":changed==6?"true":"999"; payload=string.Join('|',fields); }
                if(mutation!="missing ENTRY") stream.OnMessage($"TRACENJ1|{a.ArmId}|{(mutation=="wrong auth"?new string('0',64):key)}|{(mutation=="stale document"?new string('e',32):doc)}|{(mutation=="stale epoch"?1:0)}|{(mutation=="entry sequence gap"?2:1)}|{payload}");
                if(mutation=="duplicate entry") stream.OnMessage($"TRACENJ1|{a.ArmId}|{key}|{doc}|0|1|{payload}");
            }
        }
        if(mutation=="second interaction")stream.OnMessage($"TRACENJ1|{a.ArmId}|{key}|{doc}|0|2|CANCEL");
        if(mutation=="epoch changed")a.OnMessage($"TRACEX1|{a.ArmId}|{key}|{doc}|0|{++seq}|EPOCH|1");
        var nav=stream.Evaluate(a.Evaluate());
        var v=new NavigationCdpVerifier();
        var w=new NavigationCdpWindow { MainFrameId="MAIN",InitialLoaderId="OLD",CommittedLoaderId="NEW",Closed=true,
          OriginDigest=v.Digest("navo\0","http://localhost:5000"),InitialUrlDigest=v.Digest("navu\0","http://localhost:5000/fixture") };
        void Feed(string kind,object x)=>typeof(NavigationCdpVerifier).GetMethod("Parse",BindingFlags.Instance|BindingFlags.NonPublic)!.Invoke(v,[w,JsonSerializer.Serialize(x),kind]);
        string url=mutation=="wrong route"?"http://localhost:5000/other":mutation=="wrong origin"?"http://other.invalid/target":"http://localhost:5000/target?type=fixture";
        if(mutation=="same URL")w.InitialUrlDigest=v.Digest("navu\0",url);
        if(mutation=="missing initial URL")w.InitialUrlDigest=null;
        if(mutation is not ("missing reason" or "reason after request"))Feed("reason",new{frameId="MAIN",reason=mutation=="reload reason"?"reload":"scriptInitiated",url});
        if(mutation=="two pending reasons")Feed("reason",new{frameId="MAIN",reason="scriptInitiated",url});
        var frame=new Dictionary<string,object?> { ["scriptId"]=mutation=="other script"?"OTHER":"SCRIPT",["lineNumber"]=mutation=="other line"?2:1,["columnNumber"]=0 };
        if(mutation=="missing script") frame.Remove("scriptId");
        if(mutation=="missing line") frame.Remove("lineNumber");
        if(mutation=="negative line")frame["lineNumber"]=-1;
        if(mutation=="wrapper line")frame["lineNumber"]=0;
        var frames=new List<object>{frame}; if(mutation=="multiple frames")frames.Add(frame);
        if(mutation=="empty stack")frames.Clear();
        var stack=new Dictionary<string,object?>{["callFrames"]=frames};
        if(mutation=="async parent")stack["parent"]=null;
        if(mutation=="async parentId")stack["parentId"]=null;
        var initiator=new Dictionary<string,object?> { ["type"]="script",["stack"]=stack };
        if(mutation=="no stack")initiator.Remove("stack");
        if(mutation=="other initiator")initiator["type"]="other";
        void Request(string id)=>Feed("request",new{requestId=id,frameId=mutation=="other frame"?"CHILD":"MAIN",loaderId=mutation=="old loader"?"OLD":"NEW",type=mutation=="XHR instead of Document"?"XHR":"Document",request=new{method=mutation=="POST"?"POST":"GET",url},initiator});
        if(mutation!="cancelled beforeunload")Request("r1");
        if(mutation=="cancelled beforeunload")w.CommittedLoaderId=null;
        if(mutation=="duplicate Document")Request("r2");
        if(mutation=="window.open")Feed("windowOpen",new{});
        if(mutation=="reason after request")Feed("reason",new{frameId="MAIN",reason="scriptInitiated",url});
        if(mutation=="request ID conflict") { frame["scriptId"]="OTHER"; Request("r1"); }
        if(mutation=="unclosed window")w.Closed=false;
        if(mutation=="superseded window")w.Superseded=true;
        if(mutation=="overflow window")w.Overflow=true;
        var browser=v.Evaluate(w,nav);var final=nav.BindBrowser(browser);
        bool expected=mutation.Length==0&&row.GetProperty("expectedEntry").GetBoolean();
        Add(row.GetProperty("name").GetString()!+(mutation.Length>0?" / "+mutation:""),expected,final,browser);
    }
    static int Main(string[] args) {
        using var select=JsonDocument.Parse(File.ReadAllText(".trace/nav-js-fix/select-results.json"));
        using var closure=JsonDocument.Parse(File.ReadAllText(".trace/nav-js-fix/closure-results.json"));
        if(args.Contains("--realm")) {
            using var current=JsonDocument.Parse(File.ReadAllText(".trace/nav-js-fix2/new-witness.json"));
            foreach(var row in current.RootElement.GetProperty("rows").EnumerateArray())Replay(row,row.GetProperty("eventType").GetString()!);
            var realm=new{layer="REALM_PRODUCTION_HOST_CDP_REPLAY",tests=Rows.Count,passed=Rows.Count-Failures,failed=Failures,wrongConfirmed=Wrong,rows=Rows};
            File.WriteAllText(".trace/nav-js-fix2/realm-retest.json",JsonSerializer.Serialize(realm,new JsonSerializerOptions{WriteIndented=true})+"\n");
            Console.WriteLine(JsonSerializer.Serialize(new{realm.layer,realm.tests,realm.passed,realm.failed,realm.wrongConfirmed}));
            return Failures==0&&Wrong==0?0:1;
        }
        if(args.Contains("--findings") || args.Contains("--primitive")) {
            bool primitive=args.Contains("--primitive");
            using var current=JsonDocument.Parse(File.ReadAllText(primitive?".trace/nav-js-fix/primitive-witness.json":".trace/nav-js-fix/findings-witness.json"));
            foreach(var row in current.RootElement.GetProperty("rows").EnumerateArray())Replay(row,row.GetProperty("eventType").GetString()!);
            var findings=new{layer="REPRODUCED_FINDING_TRANSCRIPTS",tests=Rows.Count,passed=Rows.Count-Failures,failed=Failures,wrongConfirmed=Wrong,rows=Rows};
            File.WriteAllText(primitive?".trace/nav-js-fix/primitive-retest.json":".trace/nav-js-fix/findings-retest.json",JsonSerializer.Serialize(findings,new JsonSerializerOptions{WriteIndented=true})+"\n");
            Console.WriteLine(JsonSerializer.Serialize(new{findings.layer,findings.tests,findings.passed,findings.failed,findings.wrongConfirmed}));
            return Failures==0&&Wrong==0?0:1;
        }
        if(args.Contains("--delta")) {
            Replay(select.RootElement.GetProperty("rows")[0],"change");
            Replay(closure.RootElement.GetProperty("rows")[0],"click");
            foreach(var mutation in new[]{"missing ROOT","missing BIND","missing SENTINEL","untrusted root","nested root","wrong token","wrong root","wrong event identity","wrong occurrence","wrong event type","bad primitive flag","missing ENTRY","wrong auth","stale document","stale epoch","entry sequence gap","second interaction","epoch changed","wrong route","wrong origin","same URL","missing reason","reason after request","two pending reasons","negative line","wrapper line","empty stack","other initiator","XHR instead of Document","request ID conflict","missing initial URL","unclosed window","superseded window","overflow window"})Replay(select.RootElement.GetProperty("rows")[0],"change",mutation);
            Grammar();
            var delta=new{layer="PRODUCTION_HOST_CDP_DELTA",tests=Rows.Count,passed=Rows.Count-Failures,failed=Failures,wrongConfirmed=Wrong,rows=Rows};
            File.WriteAllText(".trace/nav-js-fix/host-delta-results.json",JsonSerializer.Serialize(delta,new JsonSerializerOptions{WriteIndented=true})+"\n");
            Console.WriteLine(JsonSerializer.Serialize(new{delta.layer,delta.tests,delta.passed,delta.failed,delta.wrongConfirmed}));
            return Failures==0&&Wrong==0?0:1;
        }
        foreach(var row in select.RootElement.GetProperty("rows").EnumerateArray())Replay(row,"change");
        foreach(var row in closure.RootElement.GetProperty("rows").EnumerateArray())if(row.TryGetProperty("messages",out _))Replay(row,"click");
        var positive=select.RootElement.GetProperty("rows")[0];
        foreach(var mutation in new[]{"missing seal","missing SELECT","missing source","duplicate entry","reload reason","other script","other line","missing script","missing line","multiple frames","async parent","async parentId","no stack","other frame","old loader","POST","cancelled beforeunload","duplicate Document","window.open"})Replay(positive,"change",mutation);
        var result=new{layer="PRODUCTION_VM_AUTHENTICATED_HOST_CDP_REPLAY",tests=Rows.Count,passed=Rows.Count-Failures,failed=Failures,wrongConfirmed=Wrong,rows=Rows};
        File.WriteAllText(".trace/nav-js-fix/host-results.json",JsonSerializer.Serialize(result,new JsonSerializerOptions{WriteIndented=true})+"\n");
        Console.WriteLine(JsonSerializer.Serialize(new{result.layer,result.tests,result.passed,result.failed,result.wrongConfirmed}));
        return Failures==0&&Wrong==0?0:1;
    }
    static void Grammar() {
        foreach(var (name,code,type,expected) in new (string,string,string,bool)[]{
          ("href","location.href='/target'","click",true),("window href","window.location.href='/target'","click",true),
          ("assign","location.assign('/target')","click",true),("replace","window.location.replace('/target')","click",true),
          ("window location","window.location='/target'","click",true),("select query","location.href='/target?type='+this.value","change",true),
          ("timer","setTimeout(()=>location.href='/target',0)","click",false),("Promise","Promise.resolve().then(()=>location.href='/target')","click",false),
          ("window.open","window.open('/target')","click",false),("iframe","frames[0].location.href='/target'","click",false),
          ("pushState","history.pushState({},'', '/target')","click",false),("replaceState","history.replaceState({},'', '/target')","click",false),
          ("reload","location.reload()","click",false),("hash only","location.hash='next'","click",false),("hash URL","location.href='/target#next'","click",false),
          ("eval","eval(\"location.href='/target'\")","click",false),("Function","Function(\"location.href='/target'\")()","click",false),
          ("setAttribute","this.setAttribute('onclick',\"location.href='/target'\")","click",false),
          ("Proxy","new Proxy(location,{}).href='/target'","click",false),("delegated BT2-039","location.href='/accounts/'+$(this).data('id')","click",false),
          ("second statement","location.href='/target'; other()","click",false),("conditional","if(flag) location.href='/target'","click",false),
          ("dynamic path","location.href='/target/'+this.value","change",false),("click query","location.href='/target?type='+this.value","click",false),
          ("unsupported event","location.href='/target'","submit",false),("dot segment","location.href='/target/../other'","click",false),
          ("cross origin","location.href='https://other.invalid/target'","click",false),("URL coercion","location.href=this.value","change",false)}) {
            bool actual=NavigationJsGrammar.Parse(code,type) is not null;
            if(actual!=expected)Failures++;
            Rows.Add(new{name="grammar "+name,expected,actual,passed=actual==expected,layer="GRAMMAR"});
        }
    }
}
