using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Trace.Browser.Trace;

static class RedirectBrowserTests
{
    static string Json(object value)=>JsonSerializer.Serialize(value);
    internal static async Task<int> Run()
    {
        int passed=0;
        void Check(bool value,string code){if(!value)throw new InvalidOperationException(code);passed++;}
        var origin=new Uri("http://127.0.0.1:"+BrowserIntegration.Port()+"/");
        var builder=WebApplication.CreateBuilder();builder.Logging.ClearProviders();
        await using var app=builder.Build();app.Urls.Add(origin.AbsoluteUri);
        var delivery=new ConcurrentDictionary<string,string>();
        app.Run(async context=>{
            string path=context.Request.Path.Value!;
            if(path is "/settings" or "/detail")delivery[path]=context.Request.Headers["traceparent"].ToString();
            if(path=="/settings") {context.Response.Redirect("/detail");return;}
            context.Response.ContentType="text/html";
            await context.Response.WriteAsync(path=="/detail"?"<!doctype html><title>done</title>":"<!doctype html><form action='/settings' method='post'><button id='submit'>Save</button></form>");
        });
        Process? browser=null;RuntimeWitnessRequestTransport? transport=null;
        RuntimeWitnessTransportHandle? post=null,get=null;
        string stage="SETUP";
        var profile=Path.Combine(Path.GetTempPath(),"trace-s2-redirect-"+Guid.NewGuid().ToString("N"));
        try {
            await app.StartAsync();
            int port=BrowserIntegration.Port();
            string chrome=Environment.GetEnvironmentVariable("TRACE_RW_CHROME")??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"Google/Chrome/Application/chrome.exe");
            if(!File.Exists(chrome))throw new InvalidOperationException("LOCAL_BROWSER_MISSING");
            var start=new ProcessStartInfo(chrome){UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden};
            foreach(string argument in new[]{"--headless=new","--no-first-run","--no-default-browser-check","--disable-background-networking",
                "--disable-component-update","--disable-sync","--disable-default-apps","--disable-client-side-phishing-detection",
                "--disable-domain-reliability","--metrics-recording-only","--disable-features=OptimizationHints,MediaRouter",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","--remote-debugging-port="+port,"--user-data-dir="+profile,"about:blank"})start.ArgumentList.Add(argument);
            browser=Process.Start(start)!;
            using var http=new HttpClient{Timeout=TimeSpan.FromSeconds(2)};
            Uri? socket=null;
            for(int attempt=0;attempt<100&&socket==null;attempt++) {
                try {
                    using var list=JsonDocument.Parse(await http.GetStringAsync($"http://127.0.0.1:{port}/json/list"));
                    socket=new Uri(list.RootElement.EnumerateArray().First(e=>e.GetProperty("type").GetString()=="page").GetProperty("webSocketDebuggerUrl").GetString()!);
                } catch(HttpRequestException){await Task.Delay(100);}catch(TaskCanceledException){await Task.Delay(100);}
            }
            if(socket==null)throw new InvalidOperationException("BROWSER_START_FENCE");
            await using var cdp=new BrowserIntegration.Cdp();await cdp.OpenAsync(socket);
            await cdp.SendAsync("Page.enable");await cdp.SendAsync("Runtime.enable");
            await cdp.SendAsync("Page.navigate",Json(new{url=origin.AbsoluteUri}));
            for(int attempt=0;attempt<100;attempt++) {
                if((await cdp.EvaluateAsync("document.readyState==='complete'&&!!document.getElementById('submit')")).GetBoolean())break;
                await Task.Delay(50);
            }
            var tree=(await cdp.SendAsync("Page.getFrameTree")).GetProperty("frameTree").GetProperty("frame");
            transport=new(new(Guid.NewGuid(),Guid.NewGuid(),Guid.NewGuid(),1,Guid.NewGuid(),tree.GetProperty("id").GetString()!,tree.GetProperty("loaderId").GetString()!),origin);
            int roots=0,errors=0;var tasks=new ConcurrentBag<Task>();
            transport.BeforeContinue=(_,handle)=>{post=handle;roots++;};
            var finished=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            cdp.Received+=(method,json)=>{
                transport.Observe(method,json);
                if(method=="Fetch.requestPaused")tasks.Add(Continue());
                if(method=="Network.loadingFinished"&&get!=null)finished.TrySetResult();
                async Task Continue() {
                    try {
                        var handle=await transport.PauseAsync(json,async command=>{await cdp.SendAsync("Fetch.continueRequest",command);});
                        if(handle!=null&&!ReferenceEquals(handle,post))get=handle;
                    } catch {Interlocked.Increment(ref errors);transport.Close();}
                }
            };
            await cdp.SendAsync("Network.enable");
            await cdp.SendAsync("Fetch.enable",Json(new{patterns=new[]{new{urlPattern=origin.AbsoluteUri+"*",resourceType="Document",requestStage="Request"}}}));
            var rect=await cdp.EvaluateAsync("(()=>{const r=document.getElementById('submit').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
            double x=rect.GetProperty("x").GetDouble(),y=rect.GetProperty("y").GetDouble();
            await cdp.SendAsync("Input.dispatchMouseEvent",Json(new{type="mousePressed",x,y,button="left",clickCount=1}));
            await cdp.SendAsync("Input.dispatchMouseEvent",Json(new{type="mouseReleased",x,y,button="left",clickCount=1}));
            stage="POST_REDIRECT_WAIT";
            await finished.Task.WaitAsync(TimeSpan.FromSeconds(15));await Task.WhenAll(tasks.ToArray());
            stage="DELIVERY_ORACLE";
            Check(errors==0,"ALL_NATIVE_PAUSES_CONTINUED");
            Check(post!=null&&get!=null&&!ReferenceEquals(post,get),"REAL_POST_REDIRECT_GET_HAVE_DISTINCT_HANDLES");
            Check(roots==1,"ONLY_POST_CAN_OWN_UI_ROOT");
            Check(delivery.TryGetValue("/settings",out var sentPost)&&sentPost==post!.TraceParent,"SERVER_RECEIVED_POST_IDENTITY");
            Check(delivery.TryGetValue("/detail",out var sentGet)&&sentGet==get!.TraceParent&&sentGet!=sentPost,"SERVER_RECEIVED_FRESH_GET_IDENTITY");
            Check(transport.BrowserLifetimeComplete(post),"REAL_POST_RESPONSE_SEALED_BEFORE_GET");
            Check(transport.BrowserLifetimeComplete(get),"REAL_GET_HAS_OWN_RESPONSE_AND_CONNECTION");
            await cdp.SendAsync("Fetch.disable");
            Console.WriteLine(Json(new{state="PASS",passed,failed=0,wrongConfirmed=0,confirmedClaims=0,scope="OWNED_CHROME_HTTP_REDIRECT"}));return 0;
        } catch {
            // No protocol/headers/response/exception text leaves this fixture.
            Console.WriteLine(Json(new{state="FAIL",passed,failed=1,wrongConfirmed=0,confirmedClaims=0,scope="OWNED_CHROME_HTTP_REDIRECT",
                stage,postCode=transport?.Status(post).Code,getCode=transport?.Status(get).Code,code="BROWSER_REDIRECT_FOCUS_FAILED"}));return 1;
        } finally {
            transport?.Close();
            if(browser!=null){try{if(!browser.HasExited){browser.Kill(true);await browser.WaitForExitAsync();}}catch{}browser.Dispose();}
            await app.StopAsync();
            string temp=Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar)+Path.DirectorySeparatorChar;
            if(Path.GetFullPath(profile).StartsWith(temp,StringComparison.OrdinalIgnoreCase)&&Directory.Exists(profile))try{Directory.Delete(profile,true);}catch{}
        }
    }
}
