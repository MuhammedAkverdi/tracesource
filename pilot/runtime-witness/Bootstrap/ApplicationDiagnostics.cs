using System.Collections;
using System.Diagnostics;
using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using Trace.RuntimeWitness.Hosting;

// Optional observation sidecar. No authority reads this file. Reflection only
// projects fixed counters and enums; it never installs/resolves an MVC service,
// returns a proof, saves source/response bytes or exports exception text.
internal sealed class ApplicationDiagnostics : IDisposable
{
    const BindingFlags Members=BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic;
    static readonly Type Host=typeof(ReceivingHost);
    static readonly HashSet<string> Codes=["G8_MVC_AUTHENTICATED_HOST_UNAVAILABLE",
        "G8_MVC_APPLICATION_IDENTITY_MISMATCH","G8_MVC_SOURCE_PROJECT_AMBIGUOUS",
        "G8_MVC_REGISTRATION_INPUT_UNSUPPORTED","G8_MVC_REGISTRATION_COMPILED_VIEW_MISMATCH",
        "G8_MVC_BUFFER_POOL_UNAVAILABLE","G8_BUILD_MVC_REFERENCE_SET_UNSUPPORTED",
        "G8_BUILD_COMPILER_DIAGNOSTICS","G8_BUILD_EMIT_FAILED","G8_BUILD_REPLAY_MISMATCH",
        "G8_BUILD_MVC_PAGE_BASE_UNSUPPORTED","G8_BUILD_HELPER_TYPE_BINDING_UNAVAILABLE"];
    readonly string path;
    readonly Timer timer;
    readonly object writeLock=new();
    readonly Dictionary<string,int> errors=[];
    bool closed;
    int snapshots;
    readonly HashSet<string> missingReferences=[];
    internal ApplicationDiagnostics(string path) {
        this.path=path;
        AppDomain.CurrentDomain.FirstChanceException+=Exception;
        timer=new Timer(_=>Write(),null,TimeSpan.FromSeconds(2),TimeSpan.FromSeconds(2));
    }
    void Exception(object? sender,FirstChanceExceptionEventArgs args) {
        // Customer exceptions cannot introduce new vocabulary or values.
        var error=args.Exception;
        string? code=error is InvalidOperationException&&Codes.Contains(error.Message)?error.Message:null;
        if(code==null&&error is InvalidOperationException&&error.Message.Length<=160&&System.Text.RegularExpressions.Regex.IsMatch(error.Message,
            @"^G8_BUILD_MVC_CSHARP_CS[0-9]{4}(_CS[0-9]{4}){0,15}$"))code=error.Message;
        if(code==null) {
            // A compiler/loader may throw before the closed G8 wrapper code.
            // Retain its class and a fixed owning component, never its message.
            var site=new StackTrace(error,false).GetFrames()?.Select(f=>f.GetMethod()?.DeclaringType?.Name)
                .FirstOrDefault(n=>n is "OwnedRazorBuild" or "OwnedMvcRazorRegistration" or "ReceivingHost");
            if(site==null)return;
            code=site+"_"+(error switch {
                InvalidOperationException=>"INVALID_OPERATION",NotSupportedException=>"NOT_SUPPORTED",
                FileNotFoundException=>"FILE_NOT_FOUND",TypeLoadException=>"TYPE_LOAD",_=>"OTHER"});
        }
        if(error is FileNotFoundException missing&&missing.FileName is {} identity&&identity.Length<=512&&
            !identity.Any(c=>c is '/' or '\\' or ':'))try {
            var name=new AssemblyName(identity).Name;
            // Code/module identity only. No file path, error message or body.
            if(name!=null&&System.Text.RegularExpressions.Regex.IsMatch(name,@"^[A-Za-z0-9_.]{1,128}$"))
                lock(errors)if(missingReferences.Count<64)missingReferences.Add(name);
        }catch { }
        lock(errors)if(errors.Count<128||errors.ContainsKey(code))
            errors[code]=Math.Min(8192,errors.GetValueOrDefault(code)+1);
    }
    static object? Field(object? owner,string name)=>owner?.GetType().GetField(name,Members)?.GetValue(owner);
    static object? Property(object? owner,string name)=>owner?.GetType().GetProperty(name,Members)?.GetValue(owner);
    static object? Static(string name)=>Host.GetField(name,BindingFlags.Static|BindingFlags.NonPublic)?.GetValue(null);
    static int Count(object? value)=>value is ICollection collection?collection.Count:0;
    static object[] Rows(object? value)=>value is IEnumerable rows?rows.Cast<object>().Take(256).ToArray():[];
    void Write() {
        lock(writeLock) {
            if(closed)return;
            try {
                object snapshot;
                lock(Static("Sync")!) {
                    var application=Static("activeApplication");var mvc=Static("mvcSource");var runtime=Static("runtime");
                    var registration=Property(mvc,"Registration");
                    object[] entries=[];int pages=0;string? diagnostic=null;
                    if(registration!=null)lock(Field(registration,"sync")!) {
                        pages=Count(Field(registration,"pages"));
                        diagnostic=Property(registration,"Diagnostic") as string;
                        entries=Rows(Field(registration,"entries")).Select(e=>(object)new {
                            request=Field(e,"Request"),ticket=Field(e,"Ticket")!=null,failed=Field(e,"Failed") is true,
                            literalCount=Count(Field(e,"Literals"))}).ToArray();
                    }
                    object[] requests=[];
                    if(runtime!=null)lock(Field(runtime,"sync")!)requests=Rows(Field(runtime,"retained"))
                        .Select(r=>(object)new {request=Field(r,"Id"),state=Field(r,"State")?.ToString(),
                            outcome=Field(r,"Outcome"),faultFlags=Field(r,"FaultFlags"),
                            seal=Field(r,"ResponseSeal")!=null,sealObservation=Field(r,"ResponseSealObservation")}).ToArray();
                    Dictionary<string,int> observedErrors;string[] missing;lock(errors){observedErrors=new(errors);missing=missingReferences.Order().ToArray();}
                    var applicationAssembly=Property(application,"Assembly") as Assembly;
                    var native=Static("authority");
                    var nativeStatus=native?.GetType().GetMethod("Status",Members)?.Invoke(native,null);
                    snapshot=new {authority="NONE",confirmedClaims=0,snapshots=++snapshots,
                        applicationPresent=application!=null,applicationLive=Property(application,"Live") is true,
                        applicationLocationEmpty=applicationAssembly?.Location=="",nativeStatus,
                        initialized=Static("initialized") is true,installed=Static("installed") is true,started=Static("started") is true,
                        registration=registration!=null,channel=Field(mvc,"Channel")!=null,pages,diagnostic,entries,requests,errors=observedErrors,missingReferences=missing};
                }
                File.WriteAllText(path+".tmp",JsonSerializer.Serialize(snapshot));File.Move(path+".tmp",path,true);
            } catch { /* Diagnostics cannot change application admission or faults. */ }
        }
    }
    public void Dispose() {
        timer.Dispose();AppDomain.CurrentDomain.FirstChanceException-=Exception;
        Write();lock(writeLock)closed=true;
    }
}
