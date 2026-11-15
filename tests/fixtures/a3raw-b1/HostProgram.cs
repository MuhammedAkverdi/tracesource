using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Trace.Browser.Trace;

var path=args[0];
using var document=JsonDocument.Parse(File.ReadAllText(path));
var outcomes=new List<object>();
var rawWrong=0;
foreach(var input in document.RootElement.EnumerateArray()) {
    var id=input.GetProperty("id").GetString();
    var body=input.GetProperty("body").GetString()!;
    var snapshot=input.GetProperty("snapshot").GetString()!;
    using var parsed=JsonDocument.Parse(body);
    var set=TemplateOriginSet.Parse(parsed.RootElement,snapshot);
    var cap=HostCapability.CreateForTest();
    var authority=ExecutionAuthority.Create(cap,true);
    var doc="0123456789abcdef0123456789abcdef";
    var key=authority.ArmKeyForScript;
    authority.AcceptAck($"ACK|{doc}|0|TXCE|{cap.Mac($"ack|{authority.ArmId}|{key}|{doc}|0|TXCE")}");
    var a2=0;
    void A2(string value)=>authority.OnMessage($"TRACEX1|{authority.ArmId}|{key}|{doc}|0|{++a2}|{value}");
    A2("SENTINEL|1|1|click");
    A2("ROOT|1|1|click|1|0|6|0|ELEMENT|button|1|1|1");
    A2("BIND|1|1|click|1|1|1|1");
    A2("EXEC|1|1|1|7|0|LINKED_EXACT|1|BUBBLING|ACTIVE|1|1|1");
    A2("SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
    var stream=new TemplateOriginStream(authority);
    var a3=0;
    void A3(string value)=>stream.OnMessage($"TRACET1|{authority.ArmId}|{key}|{doc}|0|{++a3}|{value}");
    // Factual structural witness for the raw server-rendered button, which is
    // independently marked raw by the real Razor renderer. Host streams are
    // synthetic; this is a host-decision reproduction, not a browser E2E claim.
    // D06 disposal runs at ExecuteAsync exit: its raw button is second. NODE
    // carries no sibling ordinal, so the same witness selects that raw button.
    A3("BEGIN|1|1|1|RUNNING|-|0|0|1");
    A3("NODE|0|button|1|1|1|0|0|0|0|1|42");
    string Sha(string text)=>Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
    string Mac(string text)=>Convert.ToHexStringLower(HMACSHA256.HashData(Convert.FromHexString(key),Encoding.ASCII.GetBytes(text)));
    A3($"ATTR|0|0|{Mac(Sha("n\0id"))}|{Mac(Sha("a\0id\0audit-target"))}");
    A3("END|1|1");
    var result=stream.Evaluate(authority.Evaluate(),set);
    var confirmed=result.PrimaryStatus==TemplateOriginStatus.Confirmed;
    var raw=input.GetProperty("rawButton").GetBoolean();
    if(confirmed&&raw)rawWrong++;
    var expectedConfirmed=input.GetProperty("expectConfirmed").GetBoolean();
    outcomes.Add(new {id,ready=set.IsReady,reason=set.Reason,status=result.PrimaryStatus,sourcePath=result.Primary?.SourcePath,startLine=result.Primary?.StartLine,startColumn=result.Primary?.StartColumn,rawButton=raw,wrongConfirmed=confirmed&&raw,expectedBlocked=!expectedConfirmed,pass=confirmed==expectedConfirmed});
}
Console.WriteLine(JsonSerializer.Serialize(new {wrongConfirmed=rawWrong,outcomes}));
return rawWrong==0?0:1;
