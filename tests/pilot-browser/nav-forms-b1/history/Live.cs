using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Trace.Browser.Trace;

namespace Audit;
internal static partial class Program
{
    static int LiveMain()
    {
        var app=new Application(); var view=new WebView2();
        var win=new Window {Title="TRACE NAV3 B2 audit",Width=650,Height=300,Content=view};
        var exit=0;
        win.Loaded+=async (_,_)=> {
            try { await LiveAttacks(view); }
            catch(Exception e) { Console.WriteLine("AUDIT_LIVE_ERROR="+e.GetType().Name); exit=1; }
            finally { view.Dispose(); win.Close(); }
        };
        app.Run(win); return exit;
    }
    static async Task LiveAttacks(WebView2 view)
    {
        using var reserve=new TcpListener(IPAddress.Loopback,0);reserve.Start();var port=((IPEndPoint)reserve.LocalEndpoint).Port;reserve.Stop();
        var origin=$"http://127.0.0.1:{port}";
        using var server=new HttpListener();server.Prefixes.Add(origin+"/");server.Start();
        using var stop=new CancellationTokenSource();
        var serving=Task.Run(async ()=> {
            try { while(!stop.IsCancellationRequested) {
                var request=await server.GetContextAsync();
                var path=request.Request.Url!.AbsolutePath;
                var cancel="document.getElementById('f').contentWindow.Event.prototype.preventDefault.call(e);chrome.webview.postMessage('AUDIT_CANCELLED|'+(e.defaultPrevented?'1':'0'));";
                var script=path=="/borrowed" ? "document.getElementById('a').addEventListener('click',e=>{"+cancel+"});"
                    : path=="/normal" ? "document.getElementById('a').addEventListener('click',e=>{e.preventDefault();chrome.webview.postMessage('AUDIT_CANCELLED|'+(e.defaultPrevented?'1':'0'));});"
                    : path=="/recovery" ? "document.getElementById('a').addEventListener('click',e=>{"+cancel+"},{once:true});"
                    : path=="/script-click" ? "document.getElementById('a').addEventListener('click',e=>{"+cancel+"document.getElementById('b').click();});"
                    : path=="/script-location" ? "document.getElementById('a').addEventListener('click',e=>{"+cancel+"location.assign('/target');});"
                    : path=="/return-click" ? "document.getElementById('a').addEventListener('click',e=>{e.returnValue=false;chrome.webview.postMessage('AUDIT_CANCELLED|'+(e.defaultPrevented?'1':'0'));document.getElementById('b').click();});"
                    : "";
                if(path=="/positive"||path=="/recovery")script="document.getElementById('a').addEventListener('click',()=>{});"+script;
                script+="window.auditFixtureReady=true;";
                var html=path=="/frame" ? "<!doctype html><html><body>fixture frame</body></html>"
                    : "<!doctype html><html><body><a id='a' href='/target' style='display:block;width:200px;height:40px'>fixture link</a><a id='b' href='/target'>script link</a><iframe id='f' src='/frame'></iframe><script>"+script+"</script></body></html>";
                var bytes=Encoding.UTF8.GetBytes(html);request.Response.ContentType="text/html; charset=utf-8";
                await request.Response.OutputStream.WriteAsync(bytes);request.Response.Close();
            }} catch(HttpListenerException) {} catch(ObjectDisposedException) {}
        });
        try {
            var env=await CoreWebView2Environment.CreateAsync(null,Path.GetFullPath(".trace/nav-forms-a2/history/webview-profile"));
            await view.EnsureCoreWebView2Async(env); var core=view.CoreWebView2;
            if(!await EventRegistrationController.InstallAsync(core)) throw new Exception("AUDIT_INSTALL_FAILED");
            var v=new NavigationCdpVerifier();if(!await v.AttachAsync(core)) throw new Exception("AUDIT_CDP_FAILED");
            ExecutionAuthority? a=null;NavigationCausalityStream? stream=null;bool earlySeal=false,cancelObserved=false;
            core.WebMessageReceived+=async (_,args)=> {var text=args.TryGetWebMessageAsString();if(text.StartsWith("TRACEX1|")) {
                a?.OnMessage(text);
                // Like the product's publication task: ask the old document to seal
                // as soon as the root capture arrives, before the new document replaces it.
                if(earlySeal&&text.Contains("|ROOT|")&&a is {} active)await core.ExecuteScriptAsync($"window.__traceEventRegistryV2.executionSeal({JsonSerializer.Serialize(active.ArmId)},{JsonSerializer.Serialize(active.SealAuth)})");
            } else if(text.StartsWith("TRACEN2|"))stream?.OnMessage(text);else if(text=="AUDIT_CANCELLED|1")cancelObserved=true;};
            async Task<string?> Js(string script)=>JsonSerializer.Deserialize<string>(await core.ExecuteScriptAsync(script));
            async Task Navigate(string path) {
                var ready=new TaskCompletionSource<bool>();
                void Done(object? sender,CoreWebView2NavigationCompletedEventArgs e)=>ready.TrySetResult(e.IsSuccess);
                core.NavigationCompleted+=Done;core.Navigate(origin+path);
                try {if(!await ready.Task.WaitAsync(TimeSpan.FromSeconds(12)))throw new Exception("AUDIT_NAV_FAILED");}
                finally{core.NavigationCompleted-=Done;}
                await Task.Delay(350);
            }
            async Task Run(string label,bool expectConfirmed) {
                earlySeal=expectConfirmed||label.Contains("then script");cancelObserved=false;
                if(!JsonSerializer.Deserialize<bool>(await core.ExecuteScriptAsync("Boolean(window.auditFixtureReady)")))throw new Exception("AUDIT_FIXTURE_SCRIPT_NOT_READY");
                a=ExecutionAuthority.Create(HostCapability.Current,true);stream=new NavigationCausalityStream(a);
                var id=JsonSerializer.Serialize(a.ArmId);var key=JsonSerializer.Serialize(a.ArmKeyForScript);
                var ack=await Js($"(()=>{{const r=window.__traceEventRegistryV2;r.executionStage({id},()=>{{}},()=>false);return r.executionArm({id},{key},{JsonSerializer.Serialize(a.ArmAuth)},true,'click');}})()");
                if(!a.AcceptAck(ack))throw new Exception("AUDIT_ACK_FAILED");
                var (doc,epoch)=a.AckIdentity;
                var navAuth=HostCapability.Current.Mac($"navarm|{a.ArmId}|{a.ArmKeyForScript}|LINK_NAV");
                var navAck=await Js($"window.__traceNavWitness.arm({id},{key},'LINK_NAV',{JsonSerializer.Serialize(navAuth)},{JsonSerializer.Serialize(doc)},{epoch})");
                var navParts=navAck?.Split('|')??[];
                if(navParts.Length!=5||navParts[1]!=doc||navParts[2]!=epoch.ToString()||navParts[3]!="TD"||!HostCapability.Current.Verify($"navack|{a.ArmId}|{a.ArmKeyForScript}|{doc}|{epoch}|LINK_NAV|TD",navParts[4]))throw new Exception("AUDIT_NAVACK_FAILED");
                var w=await v.OpenAsync(core);
                var point=JsonSerializer.Deserialize<double[]>(await core.ExecuteScriptAsync("(()=>{const r=document.getElementById('a').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()"))!;
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new{type="mousePressed",x=point[0],y=point[1],button="left",clickCount=1}));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",JsonSerializer.Serialize(new{type="mouseReleased",x=point[0],y=point[1],button="left",clickCount=1}));
                await Task.Delay(200);
                await Js($"window.__traceEventRegistryV2.executionSeal({id},{JsonSerializer.Serialize(a.SealAuth)})");
                await Task.Delay(80);
                var execution=a.Evaluate();var nav=stream.Evaluate(execution);var raw=nav.State;
                await v.CloseAsync(w);var cdp=v.Evaluate(w,nav);
                nav=nav.BindBrowser(cdp); // Same publication boundary as NextInteractionController.
                var confirmed=nav.State=="CONFIRMED";
                var passed=confirmed==expectConfirmed&&execution.IsSealed&&execution.RuntimeHandlerExecution=="CONFIRMED"&&
                    (expectConfirmed?cdp.State=="VERIFIED"&&nav.Facts.All(f=>f.Method=="GET"&&f.Path=="/target"):cancelObserved);
                Console.WriteLine(JsonSerializer.Serialize(new{kind="LIVE_CANDIDATE_SOURCES",label,cancelObserved,sealedRoot=execution.IsSealed,root=execution.RuntimeHandlerExecution,raw,navigation=nav.State,nav.Reason,cdp=cdp.State,cdpReason=cdp.Reason,interactionId=nav.InteractionId,documentGeneration=nav.DocumentGeneration,sequenceFacts=nav.Facts.Select(f=>new{f.FactId,f.Sequence,f.Status,f.Method,f.Path}),cdpProof=cdp.Verifications,requests=w.Documents.Values.Select(r=>new{r.Type,r.InitiatorType,r.Reason,browserRequest=v.IdentityForTest(r.RequestId),hasFrame=r.FrameId!=null,hasLoader=r.LoaderId!=null}),requestCount=w.Documents.Count,expectedConfirmed=expectConfirmed,actualConfirmed=confirmed,passed,wrongConfirmed=confirmed&&!expectConfirmed}));
                if(confirmed&&!expectConfirmed)Violations++;
                if(!passed)exitFailures++;
                await Js($"window.__traceEventRegistryV2.executionDisarm({id},{JsonSerializer.Serialize(a.DisarmAuth)})");
                var disarm=HostCapability.Current.Mac("navdisarm|"+a.ArmId);
                await Js($"window.__traceNavWitness.disarm({id},{JsonSerializer.Serialize(disarm)})");
            }
            if(!ValueOnly){
            await Navigate("/normal");await Run("ordinary preventDefault",false);
            await Navigate("/borrowed");await Run("borrowed iframe preventDefault",false);
            await Run("borrowed cancellation same-document second arm",false);
            await Navigate("/positive");await Run("native positive baseline",true);
            }
            await Navigate("/positive");await core.ExecuteScriptAsync("Array.prototype.join=function(){return '/forged';};String.prototype.split=function(){return ['','forged'];};Object.defineProperty(URL.prototype,'pathname',{configurable:true,get:function(){return '/forged';}});");await Run("new positive intrinsic tamper",true);
            await Navigate("/recovery");await Run("first arm borrowed cancel",false);await Run("new positive same-document recovery",true);
            if(!ValueOnly){
            await Navigate("/script-click");await Run("borrowed cancel then script anchor click",false);
            await Navigate("/return-click");await Run("returnValue cancel then script anchor click",false);
            await Navigate("/script-location");await Run("borrowed cancel then script location",false);
            }
            Console.WriteLine("LIVE_WRONG_CONFIRMED="+Violations);
            if(exitFailures>0)throw new Exception("AUDIT_LIVE_EXPECTATION_FAILED");
        } finally {stop.Cancel();server.Stop();await serving;}
    }
    static int exitFailures;
    static bool ValueOnly;
}
