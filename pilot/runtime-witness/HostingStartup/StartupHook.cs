using System.Diagnostics;
using System.Security.Cryptography;
using Microsoft.Extensions.Hosting;
using Trace.RuntimeWitness.Hosting;

// CLR startup hooks require this exact global name. This assembly is separate
// from the net5 S1 hook; merely installing S1 never enables S2.
public static class StartupHook
{
    public static void Initialize()
    {
        if(Environment.GetEnvironmentVariable("TRACE_RW_S2_ENABLE")!="1")return;
        try { ReceivingHost.Initialize(); }
        catch { ReceivingHost.Reject("UNVERIFIED_RW_S2_HOST_STARTUP"); }
    }
}

namespace Trace.RuntimeWitness.Hosting
{
    internal static partial class ReceivingHost
    {
        static readonly object Sync=new();
        static FileStream? hookPin,nativePin;
        static string native="";
        static bool initialized,closed;
        static string code="UNVERIFIED_RW_S2_HOST_DISABLED";
        static readonly List<IDisposable> subscriptions=[];
        static string Hash(FileStream file) {file.Position=0;return Convert.ToHexString(SHA256.HashData(file)).ToLowerInvariant();}
        static bool Expected(string hash)=>hash.Length==64&&hash.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f');
        internal static void Initialize()
        {
            lock(Sync) {
                if(initialized||closed) {Reject("TRACE_STOPPED_RW_S2_HOST_REPLAY");return;}
                if(!OperatingSystem.IsWindows()||!Environment.Is64BitProcess||Environment.Version.Major!=9) {
                    Reject("UNVERIFIED_RW_S2_HOST_PROFILE");return;
                }
                string image=typeof(ReceivingHost).Assembly.Location;
                native=Environment.GetEnvironmentVariable("TRACE_RW_S2_NATIVE_PATH")??"";
                string hookHash=Environment.GetEnvironmentVariable("TRACE_RW_S2_HOOK_SHA256")??"";
                string nativeHash=Environment.GetEnvironmentVariable("TRACE_RW_S2_NATIVE_SHA256")??"";
                string profiler=Environment.GetEnvironmentVariable("CORECLR_PROFILER_PATH_64")??Environment.GetEnvironmentVariable("CORECLR_PROFILER_PATH")??"";
                if(!Path.IsPathFullyQualified(native)||!Path.IsPathFullyQualified(profiler)||
                    !string.Equals(Path.GetFullPath(native),Path.GetFullPath(profiler),StringComparison.OrdinalIgnoreCase)||
                    Environment.GetEnvironmentVariable("CORECLR_ENABLE_PROFILING")!="1"||
                    Environment.GetEnvironmentVariable("CORECLR_PROFILER")!="{27DC5775-369D-4AAF-9A82-3FC3D75D8832}"||
                    Environment.GetEnvironmentVariable("TRACE_RW_SPIKE_CALLSITE")!="1"||
                    Environment.GetEnvironmentVariable("TRACE_RW_SPIKE_CALLSITE_EXACT")!="1"||
                    Environment.GetEnvironmentVariable("TRACE_RW_SPIKE_REQUEST_TARGET")!="1"||
                    Environment.GetEnvironmentVariable("COMPlus_ReadyToRun")!="0"||
                    Environment.GetEnvironmentVariable("COMPlus_TieredCompilation")!="0"||
                    !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("DOTNET_MODIFIABLE_ASSEMBLIES"))||
                    !Expected(hookHash)||!Expected(nativeHash)) {Reject("UNVERIFIED_RW_S2_HOST_LAUNCH");return;}
                hookPin=new FileStream(image,FileMode.Open,FileAccess.Read,FileShare.Read);
                nativePin=new FileStream(native,FileMode.Open,FileAccess.Read,FileShare.Read);
                if(Hash(hookPin)!=hookHash||Hash(nativePin)!=nativeHash) {Reject("TRACE_STOPPED_RW_S2_HOST_PACKAGE_PIN");return;}
                initialized=true;code="RW_S2_HOST_STARTUP_PINNED";
                subscriptions.Add(DiagnosticListener.AllListeners.Subscribe(new HostListeners()));
                AppDomain.CurrentDomain.ProcessExit+=(_,_)=>Close();
            }
        }
        internal static void Reject(string reason)
        {
            lock(Sync) {closed=true;code=reason;applicationComposer?.Dispose();activeApplication?.Dispose();applicationParent?.Dispose();applicationHost?.Dispose();runtime?.Dispose();authority?.Dispose();hookPin?.Dispose();nativePin?.Dispose();
                foreach(var subscription in subscriptions)subscription.Dispose();subscriptions.Clear();}
        }
        internal static void Close()=>Reject("TRACE_STOPPED_RW_S2_HOST_CLOSED");
        sealed class HostListeners:IObserver<DiagnosticListener>
        {
            public void OnNext(DiagnosticListener listener) {
                if(listener.Name!="Microsoft.Extensions.Hosting")return;
                lock(Sync) {if(!closed)subscriptions.Add(listener.Subscribe(new HostEvents(),name=>name=="HostBuilding"));}
            }
            public void OnError(Exception error) { }
            public void OnCompleted() { }
        }
        sealed class HostEvents:IObserver<KeyValuePair<string,object?>>
        {
            public void OnNext(KeyValuePair<string,object?> value) {
                if(value.Key!="HostBuilding"||value.Value is not IHostBuilder builder)return;
                // Deployment notification only, NEVER request/method evidence.
                // Append after the application's builder callbacks. Spoofed
                // diagnostics cannot create accepted sockets/native occurrences.
                builder.ConfigureServices((_,services)=> {
                    try {Install(services);}catch {Reject("UNVERIFIED_RW_S2_HOST_SERVER_PROFILE");}
                });
            }
            public void OnError(Exception error) { }
            public void OnCompleted() { }
        }
    }
}
