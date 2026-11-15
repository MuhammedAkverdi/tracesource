using System.Text.Json;
using Trace.Browser.Trace;
namespace FormsAudit;
internal static class HostReplay
{
    static readonly List<object> Rows=[];
    internal static int Run()
    {
        foreach(var scenario in new[]{"native","missing-seal","untrusted","nested","wrong-event","early-sentinel","missing-occurrence","epoch","nav-gap","nav-stale-arm","nav-stale-doc","nav-stale-epoch","nav-cancelled","malformed","disabled","wrong-form","ambiguous","implicit-multiple","frame","target","cross-origin","multipart","nav-no-fact","begin-kind-conflict","missing-prevented","missing-shadow","missing-ambiguous","missing-cross-origin","missing-disabled"})
        {
            var cap=HostCapability.CreateForTest();var eventType=scenario=="wrong-event"?"click":"submit";var a=ExecutionAuthority.Create(cap,true,eventType);
            const string doc="0123456789abcdef0123456789abcdef";var key=a.ArmKeyForScript;a.AcceptAck($"ACK|{doc}|0|TXCE|{cap.Mac($"ack|{a.ArmId}|{key}|{doc}|0|TXCE")}");var seq=0;
            void A2(string payload)=>a.OnMessage($"TRACEX1|{a.ArmId}|{key}|{doc}|0|{++seq}|{payload}");var trust=scenario=="untrusted"?"0":"1";var occurrence=scenario=="missing-occurrence"?"0|0":"1|1";
            if(scenario!="missing-occurrence")A2("SENTINEL|1|1|"+eventType);
            A2($"ROOT|1|1|{eventType}|{trust}|{(scenario=="nested"?"1":"0")}|6|0|ELEMENT|form|0|{occurrence}");A2($"BIND|1|1|{eventType}|{trust}|1|{occurrence}");
            if(scenario!="missing-seal")A2("SEAL|1|SEALED|0|1|0|0|0|0|"+(scenario=="early-sentinel"?"UNVERIFIED_EARLY_SENTINEL":"APPLICATION_HANDLER_IDENTITY_UNVERIFIED"));if(scenario=="epoch")A2("EPOCH|1");
            var nav=new NavigationCausalityStream(a);var fields="FORM_NATIVE|1|0|1|0|1|0|1|-|-|-|-|-|-|/target|GET|1|1|0|1|1|0|-|1|-|0|-|-|-".Split('|');
            var changes=new Dictionary<string,(int,string)>{["disabled"]=(21,"1"),["wrong-form"]=(20,"0"),["ambiguous"]=(6,"1"),["frame"]=(5,"0"),["target"]=(17,"0"),["cross-origin"]=(18,"1"),["multipart"]=(16,"0"),["missing-prevented"]=(2,"-"),["missing-shadow"]=(4,"-"),["missing-ambiguous"]=(6,"-"),["missing-cross-origin"]=(18,"-"),["missing-disabled"]=(21,"-")};if(changes.TryGetValue(scenario,out var change))fields[change.Item1]=change.Item2;
            if(scenario=="implicit-multiple"){fields[19]="0";fields[26]="2";}
            void Nav(int n,string body)=>nav.OnMessage($"TRACEN2|{(scenario=="nav-stale-arm"?"trace-arm-"+new string('f',32):a.ArmId)}|{key}|{(scenario=="nav-stale-doc"?new string('e',32):doc)}|{(scenario=="nav-stale-epoch"?"1":"0")}|{n}|{body}");
            if(scenario!="nav-no-fact"){Nav(1,"BEGIN|"+(scenario=="begin-kind-conflict"?"LINK_NAV":"FORM_NATIVE")+"|1|0");Nav(scenario=="nav-gap"?4:2,"FACT|"+(scenario=="malformed"?"FORM_NATIVE":string.Join('|',fields)));Nav(3,"END|1");if(scenario=="nav-cancelled")Nav(4,"CANCEL|FORM_NATIVE");}
            var execution=a.Evaluate();var raw=nav.Evaluate(execution);string? boundState=null;
            if(scenario=="begin-kind-conflict"||scenario.StartsWith("missing-")&&scenario is not ("missing-seal" or "missing-occurrence")){
                var verifier=new NavigationCdpVerifier();var w=new NavigationCdpWindow{MainFrameId="MAIN",OriginDigest=verifier.Digest("navo\0","http://localhost:5000"),InitialLoaderId="OLD",CommittedLoaderId="NEW",Closed=true};
                void Feed(string kind,object payload)=>typeof(NavigationCdpVerifier).GetMethod("Parse",System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Instance)!.Invoke(verifier,[w,JsonSerializer.Serialize(payload),kind]);
                Feed("reason",new{frameId="MAIN",reason="formSubmissionGet",url="http://localhost:5000/target"});Feed("request",new{requestId="r1",frameId="MAIN",loaderId="NEW",type="Document",request=new{method="GET",url="http://localhost:5000/target"},initiator=new{type="other"}});boundState=raw.BindBrowser(verifier.Evaluate(w,raw)).State;
            }
            var expected=scenario=="native";var actual=raw.State=="CONFIRMED";Rows.Add(new{scenario,expectedConfirmed=expected,actualConfirmed=actual,passed=expected==actual&&execution.RuntimeHandlerExecution=="UNVERIFIED"&&(boundState is null||boundState=="UNVERIFIED")&&(!expected?raw.Facts.All(f=>f.Method is null&&f.Path is null):true),reason=raw.Reason,sealedRoot=execution.IsSealed,handler=execution.RuntimeHandlerExecution,boundState});
        }
        var v=new NavigationCdpVerifier();
        NavigationCausalityEvidence Claim(string method="POST",string path="/redirect")=>new("CONFIRMED",NavigationStatus.Confirmed,"fixture-arm","fixture-doc:0",[new NavigationFact("fixture-arm:1",1,NavigationStatus.Confirmed,"FORM_NATIVE",method,path,null,null)]);
        void Parse(NavigationCdpWindow w,string kind,object value)=>typeof(NavigationCdpVerifier).GetMethod("Parse",System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Instance)!.Invoke(v,[w,JsonSerializer.Serialize(value),kind]);
        NavigationCdpWindow Window()=>new(){MainFrameId="MAIN",InitialLoaderId="OLD",CommittedLoaderId="NEW",Closed=true,OriginDigest=v.Digest("navo\0","http://localhost:5000")};
        void Request(NavigationCdpWindow w,string method,string path,string initiator="other",bool redirect=false){var obj=new Dictionary<string,object?>{["requestId"]="r1",["frameId"]="MAIN",["loaderId"]="NEW",["type"]="Document",["request"]=new{method,url="http://localhost:5000"+path},["initiator"]=new{type=initiator}};if(redirect)obj["redirectResponse"]=new{status=302};Parse(w,"request",obj);}
        foreach(var scenario in new[]{"initial POST then 302 GET","redirect final route claim","redirect final GET method claim","wrong browser method","wrong browser action","no committed document","script initiator","missing browser reason"}){
            var w=Window();if(scenario!="missing browser reason")Parse(w,"reason",new{frameId="MAIN",reason="formSubmissionPost",url="http://localhost:5000/redirect"});Request(w,"POST","/redirect",scenario=="script initiator"?"script":"other");
            if(scenario.Contains("redirect")||scenario.StartsWith("initial"))Request(w,"GET","/target",redirect:true);
            if(scenario=="no committed document")w.CommittedLoaderId=null;
            var claim=scenario=="redirect final route claim"?Claim("GET","/target"):scenario is "redirect final GET method claim" or "wrong browser method"?Claim("GET"):scenario=="wrong browser action"?Claim("POST","/target"):Claim();
            var proof=v.Evaluate(w,claim);var final=claim.BindBrowser(proof);var expected=scenario=="initial POST then 302 GET";var actual=final.State=="CONFIRMED";Rows.Add(new{scenario,expectedConfirmed=expected,actualConfirmed=actual,passed=expected==actual,reason=final.Reason,cdp=proof.State});
        }
        Console.WriteLine(JsonSerializer.Serialize(new{candidate="SOURCE_LINKED_FIXTURE",layer="AUTHENTICATED_HOST_REPLAY",rows=Rows}));
        return JsonSerializer.SerializeToElement(Rows).EnumerateArray().All(r=>r.GetProperty("passed").GetBoolean())?0:1;
    }
}
