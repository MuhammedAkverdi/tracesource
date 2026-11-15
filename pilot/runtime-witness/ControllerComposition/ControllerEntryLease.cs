using System.Reflection;
using System.Runtime.Loader;

namespace Trace.RuntimeWitness.ControllerComposition;

internal sealed record ControllerEntryResult(string State,string Code,int? ExitCode=null);

// This is an executable loader, not an attestation of Assembly.GetEntryAssembly.
// A trusted host must own the launch and retain the source lease for the epoch.
// Default-context dependencies, S1 entry identity and runtime certification are
// separate admission requirements. Neither an async Main nor its Task proves
// the logical lifetime of an async controller invocation.
internal sealed class ControllerEntryLease : IDisposable,IControllerSourceLease
{
    readonly object sync=new();
    readonly ControllerSourceLease source;
    readonly MethodInfo entry;
    readonly ControllerDependencyLease? dependencies;
    bool started,closed,failed;
    internal Assembly Assembly=>source.Assembly;
    internal ControllerSourceLease LoadedSource=>source;
    internal ControllerDependencyLease? Dependencies=>dependencies;
    internal bool Live {get {lock(sync)return !closed&&!failed&&source.Live&&(dependencies?.Live??true);}}
    bool IControllerSourceLease.Live=>Live;
    internal ControllerEntryLease(ControllerSourceLease source,ControllerDependencyLease? dependencies=null)
    {
        this.source=source;
        this.dependencies=dependencies;
        try {
            entry=source.Assembly.EntryPoint??throw Refuse("ENTRY_MISSING");
            var parameters=entry.GetParameters();
            if(AssemblyLoadContext.GetLoadContext(source.Assembly)!=AssemblyLoadContext.Default||
                !ReferenceEquals(entry.Module,source.Assembly.ManifestModule)||!entry.IsStatic||entry.ContainsGenericParameters||
                !(parameters.Length==0||parameters.Length==1&&parameters[0].ParameterType==typeof(string[]))||
                !(entry.ReturnType==typeof(void)||entry.ReturnType==typeof(int)||entry.ReturnType==typeof(Task)||entry.ReturnType==typeof(Task<int>)))
                throw Refuse("ENTRY_PROFILE");
        } catch {source.Dispose();dependencies?.Dispose();throw;}
    }
    ControllerSourceSubject? IControllerSourceLease.Subject(MethodInfo method)
    {
        lock(sync)return started&&Live?source.Subject(method):null;
    }
    ControllerAsyncSourceSubject? IControllerSourceLease.AsyncSubject(MethodInfo method)
    {
        lock(sync)return started&&Live?source.AsyncSubject(method):null;
    }
    internal async Task<ControllerEntryResult> RunAsync(string[] arguments)
    {
        string[] copy;
        lock(sync) {
            if(!Live)return new("UNVERIFIED","UNVERIFIED_RW_S2_SOURCE_ENTRY_CLOSED");
            // Repeating Main is a conflicting lifetime. Revoke earlier reads.
            if(started) {failed=true;return new("TRACE_STOPPED","TRACE_STOPPED_RW_S2_SOURCE_ENTRY_REPLAY");}
            if(arguments==null)return new("UNVERIFIED","UNVERIFIED_RW_S2_SOURCE_ENTRY_ARGUMENTS");
            copy=arguments.ToArray();started=true;
        }
        int exit=0;
        try {
            object? result=entry.Invoke(null,entry.GetParameters().Length==0?null:[copy]);
            if(result is Task<int> integer)exit=await integer.ConfigureAwait(false);
            else if(result is Task task)await task.ConfigureAwait(false);
            else if(result is int integerExit)exit=integerExit;
        } catch {
            lock(sync)failed=true;
            // No application exception message, stack, body or argument export.
            return new("UNVERIFIED","UNVERIFIED_RW_S2_SOURCE_ENTRY_FAILED");
        }
        lock(sync) {
            if(!Live)return new("UNVERIFIED","UNVERIFIED_RW_S2_SOURCE_ENTRY_REVOKED");
            return new("OBSERVED","RW_S2_PINNED_ENTRY_COMPLETED",exit);
        }
    }
    static InvalidOperationException Refuse(string code)=>new("UNVERIFIED_RW_S2_SOURCE_"+code);
    public void Dispose(){lock(sync){if(closed)return;closed=true;source.Dispose();dependencies?.Dispose();}}
}
