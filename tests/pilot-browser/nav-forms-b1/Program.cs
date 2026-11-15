using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Trace.Browser.Trace;

namespace FormsAudit;
internal static class Program
{
    static readonly List<object> Results=[];
    static int Failures;
    [STAThread] static int Main(string[] args)
    {
        if(args.Contains("--host"))return HostReplay.Run();
        var app=new Application();var view=new WebView2();
        var win=new Window{Title="TRACE native form audit",Width=650,Height=400,Left=-10000,Top=-10000,ShowInTaskbar=false,ShowActivated=false,Content=view};
        win.Loaded+=async(_,_)=>{try{await Run(view,args.Contains("--delta-native"));}catch(Exception e){Console.WriteLine("AUDIT_ERROR="+e.GetType().Name+":"+e.Message);Failures++;}finally{view.Dispose();win.Close();}};
        app.Run(win);Console.WriteLine(JsonSerializer.Serialize(new{candidate="SOURCE_LINKED_FIXTURE",layer="NATIVE_CANDIDATE_SOURCES",failures=Failures,results=Results}));return Failures==0?0:1;
    }
    static async Task Run(WebView2 view,bool delta)
    {
        using var reserve=new TcpListener(IPAddress.Loopback,0);reserve.Start();var port=((IPEndPoint)reserve.LocalEndpoint).Port;reserve.Stop();
        var origin=$"http://127.0.0.1:{port}";using var server=new HttpListener();server.Prefixes.Add(origin+"/");server.Start();
        using var stop=new CancellationTokenSource();
        var serving=Task.Run(async()=>{try{while(!stop.IsCancellationRequested){var q=await server.GetContextAsync();var path=q.Request.Url!.AbsolutePath;
            if(path=="/redirect"){q.Response.StatusCode=302;q.Response.RedirectLocation="/target";q.Response.Close();continue;}
            // No request/response body, input value or headers are collected or logged.
            var html=path=="/frame"||path=="/target"?"<!doctype html><body>local fixture</body>":"<!doctype html><body><form id='form' action='/target'><button id='button' style='width:180px;height:45px'>submit</button><input id='text'></form><form id='form2' action='/target'><button id='button2'>submit2</button></form><iframe id='frame' name='dest' src='/frame'></iframe></body>";
            var bytes=Encoding.UTF8.GetBytes(html);q.Response.ContentType="text/html; charset=utf-8";await q.Response.OutputStream.WriteAsync(bytes);q.Response.Close();}}catch(HttpListenerException){}catch(ObjectDisposedException){}});
        try{
            var env=await CoreWebView2Environment.CreateAsync(null,Path.GetFullPath(".trace/nav-forms-a2/webview-profile"));await view.EnsureCoreWebView2Async(env);var core=view.CoreWebView2;
            if(!await EventRegistrationController.InstallAsync(core))throw new Exception("INSTALL_FAILED");var verifier=new NavigationCdpVerifier();if(!await verifier.AttachAsync(core))throw new Exception("CDP_FAILED");
            ExecutionAuthority? a=null;NavigationCausalityStream? stream=null;bool rootSeen=false;
            core.WebMessageReceived+=async(_,args)=>{var m=args.TryGetWebMessageAsString();if(m.StartsWith("TRACEX1|")){a?.OnMessage(m);if(m.Contains("|ROOT|")&&a is {} active){rootSeen=true;await core.ExecuteScriptAsync($"__traceEventRegistryV2.executionSeal({JsonSerializer.Serialize(active.ArmId)},{JsonSerializer.Serialize(active.SealAuth)})");}}else if(m.StartsWith("TRACEN2|"))stream?.OnMessage(m);};
            async Task<string?> Js(string js)=>JsonSerializer.Deserialize<string>(await core.ExecuteScriptAsync(js));
            async Task Navigate(){var ready=new TaskCompletionSource<bool>();void Done(object? s,CoreWebView2NavigationCompletedEventArgs e)=>ready.TrySetResult(e.IsSuccess);core.NavigationCompleted+=Done;core.Navigate(origin+"/fixture");try{if(!await ready.Task.WaitAsync(TimeSpan.FromSeconds(12)))throw new Exception("NAV_FAILED");}finally{core.NavigationCompleted-=Done;}await Task.Delay(350);}
            async Task Arm(){rootSeen=false;a=ExecutionAuthority.Create(HostCapability.Current,true,"submit");stream=new(a);var id=JsonSerializer.Serialize(a.ArmId);var key=JsonSerializer.Serialize(a.ArmKeyForScript);
                var ack=await Js($"(()=>{{const r=__traceEventRegistryV2;r.executionStage({id},()=>{{}},()=>false);return r.executionArm({id},{key},{JsonSerializer.Serialize(a.ArmAuth)},true,'submit');}})()");if(!a.AcceptAck(ack))throw new Exception("ACK_FAILED");var(doc,epoch)=a.AckIdentity;
                var auth=HostCapability.Current.Mac($"navarm|{a.ArmId}|{a.ArmKeyForScript}|FORM_NATIVE");var navAck=await Js($"__traceNavWitness.arm({id},{key},'FORM_NATIVE',{JsonSerializer.Serialize(auth)},{JsonSerializer.Serialize(doc)},{epoch})");var p=navAck?.Split('|')??[];
                if(p.Length!=5||p[1]!=doc||p[2]!=epoch.ToString()||p[3]!="TD"||!HostCapability.Current.Verify($"navack|{a.ArmId}|{a.ArmKeyForScript}|{doc}|{epoch}|FORM_NATIVE|TD",p[4]))throw new Exception("NAVACK_FAILED");}
            async Task Click(string element="button"){var xy=JsonSerializer.Deserialize<double[]>(await core.ExecuteScriptAsync($"(()=>{{const r=document.getElementById('{element}').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];}})()"))!;foreach(var type in new[]{"mousePressed","mouseReleased"})await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new{type,x=xy[0],y=xy[1],button="left",clickCount=1}));}
            async Task Case(string label,bool expected,string setup="",string action="",bool reload=true,bool enter=false){if(reload)await Navigate();if(setup!="")await core.ExecuteScriptAsync(setup);await Arm();var w=await verifier.OpenAsync(core);
                if(action!="")await core.ExecuteScriptAsync(action);else if(enter){await core.ExecuteScriptAsync("document.getElementById('text').focus()");await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent","{\"type\":\"keyDown\",\"key\":\"Enter\",\"code\":\"Enter\",\"windowsVirtualKeyCode\":13}");await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent","{\"type\":\"keyUp\",\"key\":\"Enter\",\"code\":\"Enter\",\"windowsVirtualKeyCode\":13}");}else await Click();
                await Task.Delay(240);await Js($"__traceEventRegistryV2.executionSeal({JsonSerializer.Serialize(a!.ArmId)},{JsonSerializer.Serialize(a.SealAuth)})");await Task.Delay(80);var execution=a.Evaluate();var raw=stream!.Evaluate(execution);await verifier.CloseAsync(w);var cdp=verifier.Evaluate(w,raw);var final=raw.BindBrowser(cdp);var confirmed=final.State=="CONFIRMED";
                var passed=confirmed==expected&&(!expected||execution.IsSealed);if(!passed)Failures++;
                Results.Add(new{label,expectedConfirmed=expected,actualConfirmed=confirmed,passed,wrongConfirmed=confirmed&&!expected,rootSeen,sealedRoot=execution.IsSealed,rootTrusted=execution.RootTrusted,handler=execution.RuntimeHandlerExecution,raw=raw.State,rawReason=raw.Reason,navigation=final.State,finalReason=final.Reason,cdp=cdp.State,cdpReason=cdp.Reason,sequence=raw.Facts.Select(f=>f.Sequence),facts=final.Facts,requests=w.Documents.Values.Select(r=>new{r.Method,r.Type,r.InitiatorType,r.Reason,hasFrame=r.FrameId!=null,hasLoader=r.LoaderId!=null})});
                Console.WriteLine("CASE_DONE "+label+" "+(passed?"PASS":"FAIL"));}
            if(delta){
                const string borrowed="document.getElementById('frame').contentWindow.HTMLFormElement.prototype.requestSubmit.call(document.getElementById('form'),document.getElementById('button'))";
                await Case("borrowed requestSubmit page formatter and zero limit",false,"Error.prepareStackTrace=()=>0;Error.stackTraceLimit=0",borrowed);
                await Case("borrowed requestSubmit delayed caller",false,action:"setTimeout(()=>{"+borrowed+"},0)");
                await Case("detached realm borrowed requestSubmit",false,"window.savedSubmit=document.getElementById('frame').contentWindow.HTMLFormElement.prototype.requestSubmit;document.getElementById('frame').remove()","savedSubmit.call(document.getElementById('form'),document.getElementById('button'))");
                await Case("native form with page formatter",true,"Error.prepareStackTrace=()=>{throw new Error('fixture formatter must not run')};Error.stackTraceLimit=0");
                await Case("locked formatter cannot prove native",false,"Object.defineProperty(Error,'prepareStackTrace',{configurable:false,value:()=>0})");
                await Case("native form after realm removed",true,"document.getElementById('frame').remove()");
                return;
            }
            await Case("native GET without JS handler",true);
            await Case("native POST without JS handler",true,"document.getElementById('form').method='post'");
            await Case("same-origin action and method override",true,"document.getElementById('button').setAttribute('formaction','/target');document.getElementById('button').setAttribute('formmethod','post')");
            await Case("normal scripted requestSubmit",false,action:"document.getElementById('form').requestSubmit(document.getElementById('button'))");
            await Case("normal scripted submit",false,action:"document.getElementById('form').submit()");
            await Case("borrowed iframe requestSubmit",false,action:"document.getElementById('frame').contentWindow.HTMLFormElement.prototype.requestSubmit.call(document.getElementById('form'),document.getElementById('button'))");
            await Case("borrowed iframe submit",false,action:"document.getElementById('frame').contentWindow.HTMLFormElement.prototype.submit.call(document.getElementById('form'))");
            await Case("preventDefault plus fetch",false,"document.getElementById('form').addEventListener('submit',e=>{e.preventDefault();fetch('/target')})");
            await Case("form target iframe",false,"document.getElementById('form').target='dest'");
            await Case("formtarget blank",false,"document.getElementById('button').setAttribute('formtarget','_blank')");
            await Case("disabled submitter script",false,"document.getElementById('button').disabled=true", "document.getElementById('frame').contentWindow.HTMLFormElement.prototype.requestSubmit.call(document.getElementById('form'),document.getElementById('button'))");
            await Case("cancelled native submit",false,"document.getElementById('form').addEventListener('submit',e=>e.preventDefault())");
            await Case("same-document second cancelled arm",false,reload:false);
            await Case("two forms duplicate submitter id",false,"document.getElementById('button2').id='button';document.getElementById('form').addEventListener('submit',e=>{e.preventDefault();document.getElementById('form2').requestSubmit()})");
            await Case("synthetic submit",false,action:"document.getElementById('form').dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:document.getElementById('button')}))");
            await Case("implicit Enter multiple buttons",true,"document.getElementById('form').appendChild(document.createElement('button'))",enter:true);
            await Case("POST 302 initial action",true,"document.getElementById('form').method='post';document.getElementById('form').action='/redirect'");
        }finally{stop.Cancel();server.Stop();await serving;}
    }
}
