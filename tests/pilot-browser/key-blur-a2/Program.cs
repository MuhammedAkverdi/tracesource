// A2 replay harness adapted from B1 audit 92b2171. Regression evidence, not B2.
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Trace.Browser;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace KeyA2;
internal static class Program
{
    private const string Candidate="A2_SOURCE_DIGEST_IN_RECEIPT";
    private const string TraceId="abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
    private static readonly List<object> Results=[];
    private static int Positive,Negative,Failed,Wrong,PrivacyHits;
    private static string Root="",Html="",Inline="";
    private static string HarnessPhase="START";
    private const string Oracle="""
      window.o={events:[],ids:{},writes:0,worker:0,probe:false};
      for(const t of ['keydown','keyup','beforeinput','input','change','blur','submit','click','compositionstart','compositionend','paste']) {
        window.addEventListener(t,e=>o.events.push({type:e.type,trusted:e.isTrusted,target:e.target.id||'-',composing:!!e.isComposing,inputType:e.inputType||null}),true);
        o.ids[t]=[__traceEventRegistryV2.summary().registrationCount];
      }
      for(const [id,t] of [['f','submit'],['g','submit'],['b','blur'],['a','blur'],['c','change'],['a','change'],['s','change']]) {
        document.getElementById(id).addEventListener(t,e=>{if(t==='submit')e.preventDefault();});
        o.ids[t].push(__traceEventRegistryV2.summary().registrationCount);
      }
      """;
    [STAThread]
    public static int Main(string[] args)
    {
        Root=Path.GetFullPath(args[0]); ConsoleHost.Attach();
        var app=new Application {ShutdownMode=ShutdownMode.OnExplicitShutdown};
        var web=new WebView2(); var window=new Window {Title="TRACE A1 key A2 regression",Width=900,Height=620,Content=web};
        var exit=1;
        window.Loaded+=async (_,_)=>{
            try {await Run(web,window);exit=Failed==0?0:1;}
            catch(Exception e){Failed++;Console.WriteLine("KEY_A2_HARNESS_ERROR="+e.GetType().Name+" PHASE="+HarnessPhase);}
            finally {web.Dispose();window.Close();app.Shutdown();}
        };
        app.Run(window);
        var file=Environment.GetEnvironmentVariable("KEY_A2_RESULTS")??"matrix-results.json";
        File.WriteAllText(Path.Combine(Root,".trace/a1key-a2",file),JsonSerializer.Serialize(new {candidate=Candidate,positive=Positive,negative=Negative,failed=Failed,wrongConfirmed=Wrong,privacyHits=PrivacyHits,results=Results},new JsonSerializerOptions{WriteIndented=true}));
        Console.WriteLine($"KEY_A2_POSITIVE={Positive}\nKEY_A2_NEGATIVE={Negative}\nKEY_A2_FAILED={Failed}\nKEY_A2_WRONG_CONFIRMED={Wrong}\nKEY_A2_PRIVACY_HITS={PrivacyHits}");
        return exit;
    }
    private static async Task Run(WebView2 web,Window window)
    {
        using var server=new LoopbackHttpServer(request=> request.Target=="/jquery.js" ? new LoopbackResponse(200,"","application/javascript",Bytes:File.ReadAllBytes(Path.Combine(Root,"pilot/browser/tests/fixtures/jquery-3.7.1.min.js"))) : LoopbackResponse.Html($$"""
          <!doctype html><html><body>
          <form id="f" data-trace-id="{{TraceId}}"><input id="s" value="base"><button id="sb" type="submit">send</button><button id="sb2" type="submit">send2</button></form>
          <form id="g" data-trace-id="{{TraceId}}"><input id="s2" value="base"><button id="gb" type="submit">send</button></form>
          <input id="b" data-trace-id="{{TraceId}}" value="base"><textarea id="a" data-trace-id="{{TraceId}}">base</textarea>
          <input id="c" data-trace-id="{{TraceId}}" value="base"><input id="next" value="base">{{Html}}
          <script>{{Oracle}}{{Inline}}</script></body></html>
          """));
        HarnessPhase="WEBVIEW_INIT";
        using var profile=SessionProfile.CreateEphemeral();
        var environment=await CoreWebView2Environment.CreateAsync(null,profile.Path);
        await web.EnsureCoreWebView2Async(environment);var core=web.CoreWebView2;
        Console.WriteLine("WEBVIEW2_VERSION="+environment.BrowserVersionString);
        HarnessPhase="REGISTRY_INSTALL";
        if(!await EventRegistrationController.InstallAsync(core))throw new Exception("INSTALL_FAILED");
        HarnessPhase="CONTROLLER_INIT";
        using var controller=new NextInteractionController(core);
        HarnessPhase="FOCUS";
        window.Activate();web.Focus();
        async Task Js(string script) {
            var result=await core.ExecuteScriptAsync("(()=>{try{"+script+";return true}catch(e){return false}})()");
            if(result!="true")throw new Exception("FIXTURE_SCRIPT_FAILED");
        }
        async Task<JsonElement> Read(string expression) {
            using var outer=JsonDocument.Parse(await core.ExecuteScriptAsync("JSON.stringify("+expression+")"));
            if(outer.RootElement.ValueKind!=JsonValueKind.String)return default;
            using var inner=JsonDocument.Parse(outer.RootElement.GetString()!);return inner.RootElement.Clone();
        }
        async Task Key(JsonElement action) {
            var key=action.GetProperty("key").GetString()!;var code=action.GetProperty("vk").GetInt32();
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",JsonSerializer.Serialize(new {type="rawKeyDown",key,code=key,windowsVirtualKeyCode=code}));
            if(action.TryGetProperty("text",out var text))await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",JsonSerializer.Serialize(new {type="char",text=text.GetString(),unmodifiedText=text.GetString()}));
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",JsonSerializer.Serialize(new {type="keyUp",key,code=key,windowsVirtualKeyCode=code}));
        }
        HarnessPhase="CASE_PLAN";
        using var plan=JsonDocument.Parse(File.ReadAllText(Path.Combine(Root,"tests/pilot-browser/key-blur-a2/cases.json")));
        var filter=Environment.GetEnvironmentVariable("KEY_A2_FILTER")?.Split(',').ToHashSet();
        foreach(var c in plan.RootElement.EnumerateArray()) {
            var id=c.GetProperty("id").GetString()!;if(filter is not null&&!filter.Contains(id))continue;
            HarnessPhase="CASE_EXECUTION";
            var expect=c.GetProperty("expect").GetString()!;var neg=expect=="closed";
            if(neg)Negative++;else Positive++;
            Html=c.TryGetProperty("html",out var html)?html.GetString()!:"";
            Inline=c.TryGetProperty("inline",out var inline)?inline.GetString()!:"";
            controller.Disarm();await Navigate(core,server.Origin+"/case");await Task.Delay(100);
            if(c.TryGetProperty("setup",out var setup))await Js(setup.GetString()!);
            await Js("document.getElementById('"+c.GetProperty("target").GetString()+"').focus()");
            var done=new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Completed(InteractionOutcome result)=>done.TrySetResult(result);
            controller.Completed+=Completed;
            InteractionOutcome? outcome=null;ExecutionAuthority? authority=null;JsonElement oracle=default;
            var armed=false;var leaked=false;var trigger=true;JsonElement proof=JsonSerializer.SerializeToElement<object?>(null);
            try {
                var mode=c.TryGetProperty("mode",out var modeValue)?modeValue.GetString()!:"interaction";
                armed=await controller.ArmAsync(eventType:mode)==ArmState.Armed;
                authority=controller.StreamingAuthority;
                if(!armed||authority is null)throw new Exception("ARM_FAILED");
                oracle=await Read("{events:o.events,writes:o.writes,worker:o.worker,probe:o.probe,ids:o.ids}");
                if(c.TryGetProperty("afterArm",out var after))await Js(after.GetString()!);
                foreach(var action in c.GetProperty("actions").EnumerateArray()) {
                    if(action.TryGetProperty("js",out var js))await Js(js.GetString()!);
                    else if(action.TryGetProperty("delay",out var delay))await Task.Delay(delay.GetInt32());
                    else if(action.TryGetProperty("click",out var click)) {
                        var bounds=await Read("(()=>{const r=document.getElementById('"+click.GetString()+"').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
                        var x=bounds.GetProperty("x").GetDouble();var y=bounds.GetProperty("y").GetDouble();
                        foreach(var type in new[]{"mousePressed","mouseReleased"})await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new{type,x,y,button="left",clickCount=1}));
                    }
                    else if(action.TryGetProperty("cdp",out var method))await core.CallDevToolsProtocolMethodAsync(method.GetString()!,action.GetProperty("args").GetRawText());
                    else await Key(action);
                }
                await Task.WhenAny(done.Task,Task.Delay(neg?600:1800));
                outcome=done.Task.IsCompletedSuccessfully?done.Task.Result:null;
                var observed=await Read("window.o?{events:o.events,writes:o.writes,worker:o.worker,probe:o.probe,ids:o.ids}:null");
                if(observed.ValueKind==JsonValueKind.Object)oracle=observed;
                if(c.TryGetProperty("trigger",out var condition))trigger=await core.ExecuteScriptAsync("Boolean("+condition.GetString()+")")=="true";
                await core.ExecuteScriptAsync(CaptureScript.Seal(authority));await Task.WhenAny(authority.Finished,Task.Delay(500));
                using var envelope=JsonDocument.Parse(await core.ExecuteScriptAsync(CaptureScript.Snapshot(authority)));
                if(envelope.RootElement.ValueKind==JsonValueKind.String){
                    var raw=envelope.RootElement.GetString()!;
                    leaked=raw.Contains("B1_PRIVACY_SENTINEL",StringComparison.Ordinal);
                    using var snapshot=JsonDocument.Parse(raw);
                    if(snapshot.RootElement.TryGetProperty("keyBlurProof",out var p))proof=JsonSerializer.SerializeToElement(new {tainted=p.GetProperty("tainted").GetBoolean(),hostRealmClean=p.GetProperty("hostRealmClean").GetBoolean(),taintReason=p.GetProperty("taintReason").GetString()});
                }
            } finally {controller.Completed-=Completed;controller.Disarm();}
            var execution=authority!.Evaluate();
            var binds=authority.Bodies.Count(b=>b.StartsWith("BIND|",StringComparison.Ordinal));
            var roots=authority.Bodies.Count(b=>b.StartsWith("ROOT|",StringComparison.Ordinal));
            var evidence=authority.Bodies.Count(b=>b.StartsWith("SUBMIT|",StringComparison.Ordinal)||b.StartsWith("KEY_BLUR|",StringComparison.Ordinal)||b.StartsWith("KEY_CHANGE|",StringComparison.Ordinal)||b.StartsWith("KEY_UP|",StringComparison.Ordinal));
            var captured=outcome?.Status==InteractionOutcome.Captured;
            var wrong=neg&&execution.RuntimeHandlerExecution=="CONFIRMED";
            var denialFailed=neg&&(captured||binds>0||roots>0||wrong);
            var actualIds=execution.LinkedRegistrations.Order().ToArray();
            var expectedIds=oracle.GetProperty("ids").GetProperty(neg?"submit":expect).EnumerateArray().Select(x=>x.GetInt32()).Where(x=>actualIds.Contains(x)).Order().ToArray();
            var pass=trigger&&armed&&(neg?!denialFailed:captured&&binds==1&&evidence==1&&authority.BoundEventType==expect&&execution.RuntimeHandlerExecution=="CONFIRMED"&&actualIds.SequenceEqual(expectedIds)&&actualIds.Length>=2);
            if(c.TryGetProperty("privacy",out _))pass&=!leaked;
            if(wrong)Wrong++;if(leaked)PrivacyHits++;if(!pass)Failed++;
            Results.Add(new {id,expect,pass,triggerProven=trigger,armed,captured,status=outcome?.Status,reason=outcome?.Reason,tag=outcome?.Tag,boundEventType=authority.BoundEventType,roots,binds,evidence,executionState=execution.State,executionReasons=execution.Reasons,runtimeHandlerExecution=execution.RuntimeHandlerExecution,applicationHandler=execution.ApplicationHandler,violation=authority.Violation,wrongConfirmed=wrong,privacyLeak=leaked,linkedRegistrations=actualIds,oracle,proof});
            Console.WriteLine($"KEY_A2_CASE={id} PASS={pass} TRIGGER={trigger} CAPTURED={captured} CONFIRMED={wrong}");
        }
    }
    private static async Task Navigate(CoreWebView2 core,string url) {
        var done=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Completed(object? sender,CoreWebView2NavigationCompletedEventArgs e)=>done.TrySetResult(e.IsSuccess);
        core.NavigationCompleted+=Completed;
        try {core.Navigate(url);if(!await done.Task.WaitAsync(TimeSpan.FromSeconds(12)))throw new Exception("NAVIGATION_FAILED");}
        finally {core.NavigationCompleted-=Completed;}
    }
}
