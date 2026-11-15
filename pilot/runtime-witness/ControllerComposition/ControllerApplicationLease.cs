using System.Reflection;

namespace Trace.RuntimeWitness.ControllerComposition;

// Joins actual native host selection to the authenticated S1 source bridge.
// This owns only its host/bridge leases, never the borrowed entry/parent binding.
// It is OBSERVED: parent-bound pre-creation pins are not runtime/compiler
// certification and application resolver/ASP.NET identity are separate gates.
internal sealed class ControllerApplicationLease : IDisposable,IControllerSourceLease
{
    readonly object sync=new();
    readonly ControllerEntryLease entry;
    ControllerHostLaunchLease? host;
    ControllerBootstrapLease? bridge;
    ControllerParentLaunchLease? parent;
    bool parentRequired;
    bool revoked;
    internal string State=>Live?"OBSERVED":"UNVERIFIED";
    internal bool Live {get {lock(sync) {
        if(revoked)return false;
        try {
            if(!entry.Live||entry.Dependencies?.Live!=true||host?.Live!=true||bridge?.Live!=true)revoked=true;
            if(parentRequired&&(parent==null||host==null||bridge==null||!bridge.MatchesParent(parent,host)))revoked=true;
        } catch {revoked=true;}
        return !revoked;
    }}}
    bool IControllerSourceLease.Live=>Live;
    internal Guid Session=>bridge?.Session??Guid.Empty;
    internal Guid ProcessInstance=>bridge?.ProcessInstance??Guid.Empty;
    internal ControllerHostLaunchLease Host=>host??throw Refuse();
    internal bool ParentBound=>parentRequired&&Live;
    // Explicit overload: a missing/closed/mismatched parent cannot fall back to
    // the standalone OBSERVED prerequisite. It does not consume another pipe.
    internal ControllerApplicationLease(ControllerEntryLease entry,Assembly s1Hook,ControllerHostFile hook,
        ControllerHostFile bootstrap,ControllerHostFile configuration,ControllerHostFile dependencies,ControllerHostFile receiver,
        ControllerParentLaunchLease? parent)
        :this(entry,s1Hook,hook,bootstrap,configuration,dependencies,receiver)
    {
        this.parent=parent;parentRequired=true;
        if(!Live){Dispose();throw Refuse();}
    }
    internal ControllerApplicationLease(ControllerEntryLease entry,Assembly s1Hook,ControllerHostFile hook,
        ControllerHostFile bootstrap,ControllerHostFile configuration,ControllerHostFile dependencies,ControllerHostFile receiver)
    {
        this.entry=entry;
        try {
            if(!entry.Live||entry.Dependencies?.Live!=true||
                !Path.IsPathFullyQualified(hook.File)||
                !string.Equals(Path.GetFullPath(s1Hook.Location),Path.GetFullPath(hook.File),StringComparison.OrdinalIgnoreCase))throw Refuse();
            host=new(bootstrap,configuration,dependencies);
            bridge=new(entry,Assembly.GetEntryAssembly()!.ManifestModule,s1Hook,hook.Sha256,bootstrap.Sha256,receiver.File,receiver.Sha256);
            if(!Live)throw Refuse();
        } catch {Dispose();throw Refuse();}
    }
    ControllerSourceSubject? IControllerSourceLease.Subject(MethodInfo method)
    {
        lock(sync) {
            if(!Live)return null;
            var subject=((IControllerSourceLease)bridge!).Subject(method);
            return Live?subject:null;
        }
    }
    ControllerAsyncSourceSubject? IControllerSourceLease.AsyncSubject(MethodInfo method)
    {
        lock(sync) {
            if(!Live)return null;
            var subject=((IControllerSourceLease)bridge!).AsyncSubject(method);
            return Live?subject:null;
        }
    }
    static InvalidOperationException Refuse()=>new("UNVERIFIED_RW_S2_APPLICATION_BINDING");
    public void Dispose(){lock(sync){revoked=true;bridge?.Dispose();host?.Dispose();}}
}
