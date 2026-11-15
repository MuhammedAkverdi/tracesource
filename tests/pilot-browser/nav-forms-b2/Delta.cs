using System.Text.Json;
using System.Reflection;
using Trace.Browser.Trace;
var rows=new List<object>();int failed=0,wrong=0;
var extra=args.Contains("--extra");var prefix=extra?"extra-":"";
foreach(var item in JsonDocument.Parse(File.ReadAllText($".trace/nav-forms-a3/{prefix}witness-cases.json")).RootElement.EnumerateArray()){
 var name=item.GetProperty("name").GetString();var expected=item.GetProperty("expectedConfirmed").GetBoolean();
 var cap=HostCapability.CreateForTest();var a=ExecutionAuthority.Create(cap,true,"submit");const string doc="0123456789abcdef0123456789abcdef";var key=a.ArmKeyForScript;
 a.AcceptAck($"ACK|{doc}|0|TXCE|{cap.Mac($"ack|{a.ArmId}|{key}|{doc}|0|TXCE")}");int seq=0;
 void A2(string body)=>a.OnMessage($"TRACEX1|{a.ArmId}|{key}|{doc}|0|{++seq}|{body}");
 // Model a valid trusted activation before the submit root. This is host replay,
 // never independent native-form authority; BindBrowser still withholds it.
 A2("SENTINEL|1|1|click");A2("SENTINEL|2|2|submit");
 A2("ROOT|1|1|submit|1|0|6|0|ELEMENT|form|0|2|2");
 A2("SUBMIT|1|1|2|2|1");A2("BIND|1|1|submit|1|1|2|2");A2("SEAL|1|SEALED|0|1|0|0|0|0|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
 var stream=new NavigationCausalityStream(a);seq=0;
 foreach(var payload in item.GetProperty("messages").EnumerateArray())stream.OnMessage($"TRACEN2|{a.ArmId}|{key}|{doc}|0|{++seq}|{payload.GetString()}");
 var execution=a.Evaluate();var raw=stream.Evaluate(execution);var v=new NavigationCdpVerifier();
 var w=new NavigationCdpWindow{MainFrameId="MAIN",InitialLoaderId="OLD",CommittedLoaderId="NEW",Closed=true,OriginDigest=v.Digest("navo\0","http://localhost:5000")};
 void Parse(string kind,object payload)=>typeof(NavigationCdpVerifier).GetMethod("Parse",BindingFlags.NonPublic|BindingFlags.Instance)!.Invoke(v,[w,JsonSerializer.Serialize(payload),kind]);
 var method=item.GetProperty("method").GetString();var path=item.GetProperty("path").GetString();
 Parse("reason",new{frameId="MAIN",reason=method=="POST"?"formSubmissionPost":"formSubmissionGet",url="http://localhost:5000"+path});
 Parse("request",new{requestId="r1",frameId="MAIN",loaderId="NEW",type="Document",request=new{method,url="http://localhost:5000"+path},initiator=new{type="other"}});
 var cdp=v.Evaluate(w,raw);var bound=raw.BindBrowser(cdp);var actual=bound.State=="CONFIRMED";
 var passed=expected==actual&&execution.IsSealed&&(expected?cdp.State=="VERIFIED"&&bound.Facts.All(f=>f.Method==method&&f.Path==path):bound.Facts.All(f=>f.Method is null&&f.Path is null));
 if(!passed)failed++;if(!expected&&actual)wrong++;
 rows.Add(new{name,expectedConfirmed=expected,actualConfirmed=actual,passed,raw=raw.State,rawReason=raw.Reason,bound=bound.State,boundReason=bound.Reason,cdp=cdp.State,cdpReason=cdp.Reason,sealedRoot=execution.IsSealed,method=bound.Facts.FirstOrDefault()?.Method,path=bound.Facts.FirstOrDefault()?.Path});
}
var summary=new{cases=rows.Count,passed=rows.Count-failed,failed,wrong,rows};File.WriteAllText($".trace/nav-forms-a3/{prefix}delta-results.json",JsonSerializer.Serialize(summary,new JsonSerializerOptions{WriteIndented=true})+"\n");Console.WriteLine(JsonSerializer.Serialize(new{cases=rows.Count,passed=rows.Count-failed,failed,wrong}));return failed==0?0:1;
