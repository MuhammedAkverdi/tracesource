extern alias G8Host;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using G8Host::Trace.RuntimeWitness.G8ResponseSpike;

namespace Trace.Browser.Trace;

// MVC has a separate Document lifetime. Subresource requests and handler-time
// mutations do not change the sealed pre-handler source subject.
internal sealed class UiSourceMvcRazorAuthority : IUiSourceAuthorityProvider, IDisposable
{
    readonly MvcSourceRegistration registration;
    readonly RuntimeWitnessOwnedBrowserTarget target;
    readonly Uri? address;
    string? documentAddress, mainFrame;
    readonly string parser, node;
    readonly List<FileStream> pins = [];
    CoreWebView2? core;
    string? request, frame, loader;
    bool failed, eligible, finished, loaded;
    byte[]? body;
    MvcSourceRegistration.Proof? proof;
    string? responseAddress;
    int responsePort;
    Task? measurement;
    int generation;
    internal string Diagnostic { get; private set; } = "G8_MVC_BROWSER_NOT_READY";
    internal object BrowserState=>new{failed,eligible,finished,loaded,bodyLength=body?.Length,hasProof=proof!=null,hasRequest=request!=null,hasMeasurement=measurement!=null};
    internal UiSourceMvcRazorAuthority(MvcSourceRegistration registration, RuntimeWitnessOwnedBrowserTarget target,
        Uri? address, string node, string parser)
    {
        this.registration=registration; this.target=target; this.address=address;
        this.node=Path.GetFullPath(node); this.parser=Path.GetFullPath(parser);
        try {
            // Keep interpreter, parser and every offline dependency immutable
            // for this producer's lifetime. No node_modules fallback.
            using var manifestStream=typeof(UiSourceMvcRazorAuthority).Assembly.GetManifestResourceStream("TRACE_BROWSER.mvc-parser-package.json")!;
            using var manifest=JsonDocument.Parse(manifestStream);
            Pin(this.node,manifest.RootElement.GetProperty("node").GetString()!);
            var root=Path.GetDirectoryName(this.parser)!;
            foreach(var file in manifest.RootElement.GetProperty("files").EnumerateObject())
                Pin(Path.Combine(root,file.Name.Replace('/',Path.DirectorySeparatorChar)),file.Value.GetString()!);
            if(!pins.Any(p=>p.Name==this.parser))throw new InvalidOperationException();
        } catch { Dispose(); throw new InvalidOperationException("G8_MVC_PARSER_PACKAGE_UNAVAILABLE"); }
    }
    void Pin(string path,string expected)
    {
        for(string? current=path;current!=null;current=Path.GetDirectoryName(current))
            if((File.GetAttributes(current)&FileAttributes.ReparsePoint)!=0)throw new InvalidOperationException();
        var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);pins.Add(file);
        if(Convert.ToHexStringLower(SHA256.HashData(file))!=expected)throw new InvalidOperationException();
    }
    internal async Task AttachAsync(CoreWebView2 browser,UiSourceDocumentAuthority capture)
    {
        if(core!=null)return; core=browser;
        using(var tree=JsonDocument.Parse(await browser.CallDevToolsProtocolMethodAsync("Page.getFrameTree","{}")))
            mainFrame=tree.RootElement.GetProperty("frameTree").GetProperty("frame").GetProperty("id").GetString();
        browser.NavigationStarting+=(_,_)=>Reset();
        browser.NavigationCompleted+=(_,e)=> { if(!e.IsSuccess)failed=true; else loaded=true; };
        browser.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent").DevToolsProtocolEventReceived+=(_,e)=> {
            try {
                using var d=JsonDocument.Parse(e.ParameterObjectAsJson); var r=d.RootElement;
                if(r.GetProperty("type").GetString()!="Document"||r.GetProperty("frameId").GetString()!=mainFrame)return;
                var url=r.GetProperty("request").GetProperty("url").GetString();
                if(!Uri.TryCreate(url,UriKind.Absolute,out var uri)||uri.Scheme!="http"||!uri.IsLoopback||
                    (address!=null&&url!=address.AbsoluteUri)){failed=true;return;}
                if(request!=null||r.TryGetProperty("redirectResponse",out var redirect)||r.GetProperty("request").GetProperty("method").GetString()!="GET"){failed=true;return;}
                request=r.GetProperty("requestId").GetString(); frame=r.GetProperty("frameId").GetString(); loader=r.GetProperty("loaderId").GetString();
                documentAddress=url;
            }catch {failed=true;}
        };
        browser.GetDevToolsProtocolEventReceiver("Network.responseReceived").DevToolsProtocolEventReceived+=(_,e)=> {
            try {
                using var d=JsonDocument.Parse(e.ParameterObjectAsJson);var r=d.RootElement;
                if(r.GetProperty("requestId").GetString()!=request)return;
                var response=r.GetProperty("response");var headers=response.GetProperty("headers").EnumerateObject().ToArray();
                responseAddress=response.GetProperty("remoteIPAddress").GetString(); responsePort=response.GetProperty("remotePort").GetInt32();
                var types=headers.Where(p=>p.Name.Equals("content-type",StringComparison.OrdinalIgnoreCase)).ToArray();
                eligible=r.GetProperty("frameId").GetString()==frame && r.GetProperty("loaderId").GetString()==loader &&
                    response.GetProperty("url").GetString()==documentAddress && response.GetProperty("status").GetInt32()==200 &&
                    types.Length==1 && types[0].Value.GetString()?.Replace(" ","",StringComparison.Ordinal).ToLowerInvariant()=="text/html;charset=utf-8" &&
                    !headers.Any(p=>p.Name.Equals("content-encoding",StringComparison.OrdinalIgnoreCase)) &&
                    (!response.TryGetProperty("fromDiskCache",out var c)||!c.GetBoolean()) &&
                    (!response.TryGetProperty("fromServiceWorker",out var w)||!w.GetBoolean());
            }catch{failed=true;}
        };
        foreach(var name in new[]{"Network.loadingFailed","Network.requestServedFromCache"})
            browser.GetDevToolsProtocolEventReceiver(name).DevToolsProtocolEventReceived+=(_,e)=>{
                try{using var d=JsonDocument.Parse(e.ParameterObjectAsJson);if(d.RootElement.GetProperty("requestId").GetString()==request)failed=true;}catch{failed=true;}
            };
        browser.GetDevToolsProtocolEventReceiver("Network.loadingFinished").DevToolsProtocolEventReceived+=(_,e)=>{
            try{using var d=JsonDocument.Parse(e.ParameterObjectAsJson);if(d.RootElement.GetProperty("requestId").GetString()==request)finished=true;}catch{failed=true;}
        };
        capture.NativeBodyMeasured+=(e,bytes)=>{
            if(e.Request.Uri!=documentAddress||e.Request.Method!="GET")return;
            if(measurement!=null){failed=true;return;} measurement=Measure(e,bytes);
        };
        await browser.CallDevToolsProtocolMethodAsync("Network.enable","{}");
        await browser.CallDevToolsProtocolMethodAsync("Page.enable","{}");
    }
    async Task Measure(CoreWebView2WebResourceResponseReceivedEventArgs e,ReadOnlyMemory<byte> bytes)
    {
        int epoch=generation;
        try{
            if(e.Response.StatusCode!=200||e.Response.Headers.Contains("content-encoding")){failed=true;return;}
            if(bytes.Length>256_000){failed=true;return;}
            {
                if(epoch!=generation)return;
                body=bytes.ToArray();
                if(body.AsSpan().StartsWith(new byte[]{0xef,0xbb,0xbf})){failed=true;return;}
                _=new UTF8Encoding(false,true).GetCharCount(body);
                for(int i=0;i<100&&!failed&&epoch==generation;i++){proof=registration.VerifyResponse(body);if(proof!=null)break;await Task.Delay(10);}
            }
        }catch{if(epoch==generation)failed=true;}
    }
    bool Current => pins.Count>0&&!failed&&eligible&&finished&&loaded&&request!=null&&frame!=null&&loader!=null&&body!=null&&proof?.Current==true&&target.Current&&
        proof.Transport is {} peer && Uri.TryCreate(documentAddress,UriKind.Absolute,out var uri) &&
        MvcSocketWitness.MatchesDocument(peer,uri,responseAddress,responsePort)&&
        registration.VerifyResponse(body) is {} unique && unique.SameTicket(proof);
    internal async Task SynchronizeAsync(){if(measurement!=null)await measurement;}
    public async Task<UiSourceAuthorityReceipt?> VerifyAsync(UiSourceVerificationContext context)
    {
        int epoch=generation;var nativeProof=proof;
        await SynchronizeAsync();
        // Authentication may finish after the initial Document response. Re-read
        // the retained host history rather than issuing another Document request.
        if(proof==null&&body!=null)proof=registration.VerifyResponse(body);
        nativeProof=proof;Diagnostic=proof==null?registration.Diagnostic:"G8_MVC_BROWSER_BINDING_REQUIRED";
        if(!Current||core==null||proof?.Transport is not {} peer||!ReferenceEquals(context.Window?.Core,core)||
            context.Window?.Failure!=null||context.Window?.MainFrameId!=frame||context.Window?.LoaderId!=loader||
            !await target.ReadAsync(core)||!await target.OwnsNetworkPeerAsync(peer.ClientPid,peer.ClientTicks))return null;
        var path=context.Stream.ReadSourceTarget(context.Execution);
        Diagnostic="G8_MVC_PREHANDLER_TARGET_PATH_REQUIRED";
        if(path==null||path.Touched||context.Origin.Primary?.RuntimeNodeIdentity!="0:"+path.RuntimeId)return null;
        using var tree=JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree","{}"));
        var f=tree.RootElement.GetProperty("frameTree").GetProperty("frame");
        if(f.GetProperty("id").GetString()!=frame||f.GetProperty("loaderId").GetString()!=loader)return null;
        using var cdp=JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Network.getResponseBody",JsonSerializer.Serialize(new{requestId=request})));
        var r=cdp.RootElement;
        var bytes=r.GetProperty("base64Encoded").GetBoolean()?Convert.FromBase64String(r.GetProperty("body").GetString()!):new UTF8Encoding(false,true).GetBytes(r.GetProperty("body").GetString()!);
        try{if(!ResponseBodyMatches(body!,bytes)||!Current)return null;}finally{Array.Clear(bytes);}
        using var world=JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.createIsolatedWorld",JsonSerializer.Serialize(new{frameId=frame,worldName="trace-g8-mvc-decoder"})));
        using var decoder=JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate",JsonSerializer.Serialize(new{contextId=world.RootElement.GetProperty("executionContextId").GetInt32(),expression="document.characterSet.toLowerCase()==='utf-8'",returnByValue=true})));
        if(decoder.RootElement.TryGetProperty("exceptionDetails",out _)||decoder.RootElement.GetProperty("result").GetProperty("value").ValueKind!=JsonValueKind.True)return null;
        var opening=await Parse(path.Path);Diagnostic="G8_MVC_PARSER_PATH_MISMATCH";
        if(opening==null||opening.StructureHash!=path.StructureHash||epoch!=generation||!ReferenceEquals(nativeProof,proof))return null;
        var mapping=proof.MapOpening(opening.Start,opening.Length);
        var mapped=mapping?.Opening;
        Diagnostic="G8_MVC_SOURCE_SPAN_MISMATCH";
        if(mapped==null)return null;
        var source=UiSourceClaimVerifier.ResolveMvcSource(context,mapped.SourceHash,mapped.Identifier,
            mapping!.StartLine,mapping.StartColumn,mapping.EndLine,mapping.EndColumn);
        if(source==null||!Current)return null;
        Diagnostic="G8_MVC_DOCUMENT_SOURCE_READY";
        var document=new VerifiedDocument(this,proof,context,mapped,opening.Selector,source);
        return UiSourceAuthorityReceipt.OwnedMvcRazor(context,document);
    }
    sealed record ParserOpening(long Start,long Length,string Selector,string StructureHash);
    internal static bool ResponseBodyMatches(ReadOnlySpan<byte> captured,ReadOnlySpan<byte> cdp)=>captured.SequenceEqual(cdp);
    async Task<ParserOpening?> Parse(int[] path)
    {
        var start=new ProcessStartInfo(node){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true};
        start.ArgumentList.Add(parser);start.ArgumentList.Add("--stdin");
        start.Environment.Remove("NODE_OPTIONS");start.Environment.Remove("NODE_PATH");
        using var child=Process.Start(start)!;
        try{
            var output=child.StandardOutput.ReadToEndAsync();var error=child.StandardError.ReadToEndAsync();
            await child.StandardInput.WriteAsync(JsonSerializer.Serialize(new{bytes=Convert.ToBase64String(body!),path}));child.StandardInput.Close();
            await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(1));await error;
            var result=await output;if(child.ExitCode!=0||result.Length>2048)return null;
            using var d=JsonDocument.Parse(result);var r=d.RootElement;
            return new(r.GetProperty("start").GetInt64(),r.GetProperty("length").GetInt64(),r.GetProperty("selector").GetString()!,r.GetProperty("structureHash").GetString()!);
        }finally{if(!child.HasExited){child.Kill(true);await child.WaitForExitAsync();}}
    }
    internal sealed class VerifiedDocument(UiSourceMvcRazorAuthority owner,MvcSourceRegistration.Proof proof,UiSourceVerificationContext bound,OwnedMvcRazorRegistration.Opening opening,string selector,TemplateOriginRecord source)
    {
        internal TemplateOriginRecord Source=>source;
        internal string SourceHash=>opening.SourceHash;
        internal string Loader=>owner.loader!;
        internal int Occurrence=>opening.Occurrence;
        internal string TargetSelector=>selector;
        internal bool Matches(UiSourceVerificationContext context)=>ReferenceEquals(context,bound)&&Current;
        internal bool Current=>owner.Current&&owner.proof?.SameTicket(proof)==true&&proof.Current;
    }
    void Reset(){generation++;if(body!=null)Array.Clear(body);body=null;proof=null;responseAddress=null;responsePort=0;documentAddress=request=frame=loader=null;failed=eligible=finished=loaded=false;measurement=null;}
    public void Dispose(){failed=true;if(body!=null)Array.Clear(body);body=null;foreach(var pin in pins)pin.Dispose();pins.Clear();}
}
