using System.Reflection;

namespace Trace.RuntimeWitness.ControllerComposition;

// Host-local recipe, not a receipt or enable flag. Compiler output and runtime
// images must still pass the actual rebuild/loader checks. Snapshot mutable
// collections before retaining anything or introducing a Default-context image.
internal sealed class ControllerApplicationRecipe
{
    internal string Root {get;}
    internal string Image {get;}
    internal string Symbols {get;}
    readonly ControllerSourceInput[] sources;
    readonly ControllerReferenceInput[] references;
    readonly ControllerRuntimeInput[] runtime;
    readonly ControllerCompilerProfile profile;
    internal ControllerApplicationRecipe(string root,IReadOnlyList<ControllerSourceInput> sources,
        IReadOnlyList<ControllerReferenceInput> references,ControllerCompilerProfile profile,string image,string symbols,
        IReadOnlyList<ControllerRuntimeInput> runtime)
    {
        Root=root;Image=image;Symbols=symbols;
        this.sources=sources.ToArray();this.references=references.ToArray();this.runtime=runtime.ToArray();
        this.profile=Copy(profile);
    }
    internal ControllerSourceClosure Rebuild()=>ControllerSourceClosure.Rebuild(Root,sources,references,
        Copy(profile),Image,Symbols);
    static ControllerCompilerProfile Copy(ControllerCompilerProfile value)=>value with {Defines=value.Defines.ToArray(),
        Replay=value.Replay==null?null:value.Replay with {Arguments=value.Replay.Arguments.ToArray(),Generated=value.Replay.Generated.ToArray()}};
    internal ControllerEntryLease Load(ControllerSourceClosure build)=>build.LoadEntryPinned(Image,Symbols,runtime);
}

// Owns the entire recipe -> source -> entry -> authenticated application chain.
// The parent is mandatory and borrowed; no standalone fallback. This class is
// a deployment prerequisite, never CertifiedProduct/CLR/root/async authority.
internal sealed class ControllerApplicationAdmission : IDisposable,IControllerSourceLease
{
    readonly object sync=new();
    ControllerSourceClosure? build;
    ControllerEntryLease? entry;
    ControllerApplicationLease? application;
    bool started,closed,finished;
    internal Assembly Assembly=>entry?.Assembly??throw Refuse();
    internal string ApplicationName=>Assembly.GetName().Name!;
    // Compiler validation of deployment selection before Main. This is not
    // a started runtime subject and cannot authorize controller execution.
    internal bool MatchesAsyncLaunchBody(MethodInfo kickoff,MethodInfo body)
    {
        lock(sync) {
            if(started||!Live||entry==null||!ReferenceEquals(kickoff.Module,Assembly.ManifestModule)||
                !ReferenceEquals(body.Module,kickoff.Module))return false;
            var source=entry.LoadedSource.AsyncSubject(kickoff);
            return source!=null&&source.Mvid==body.Module.ModuleVersionId&&source.MoveNextToken==body.MetadataToken&&Live;
        }
    }
    internal Guid Session {get {lock(sync)return Live?application!.Session:Guid.Empty;}}
    internal Guid ProcessInstance {get {lock(sync)return Live?application!.ProcessInstance:Guid.Empty;}}
    internal bool Live {get {lock(sync)return !closed&&!finished&&build?.Live==true&&application?.Live==true;}}
    internal bool ParentBound {get {lock(sync)return Live&&application?.ParentBound==true;}}
    bool IControllerSourceLease.Live=>Live;
    internal string State=>Live?"OBSERVED":"UNVERIFIED";
    internal static ControllerApplicationAdmission Open(ControllerApplicationRecipe recipe,Assembly s1Hook,
        ControllerHostFile hook,ControllerHostFile bootstrap,ControllerHostFile configuration,ControllerHostFile dependencies,
        ControllerHostFile receiver,ControllerParentLaunchLease? parent)
    {
        var result=new ControllerApplicationAdmission();
        try {
            // Refuse missing/closed parent before irreversible application load.
            if(parent?.Live!=true)throw Refuse();
            result.build=recipe.Rebuild();
            result.entry=recipe.Load(result.build);
            result.application=new(result.entry,s1Hook,hook,bootstrap,configuration,dependencies,receiver,parent);
            if(!result.Live)throw Refuse();
            return result;
        } catch {result.Dispose();throw Refuse();}
    }
    ControllerSourceSubject? IControllerSourceLease.Subject(MethodInfo method)
    {
        lock(sync) {
            if(!started||!Live)return null;
            var subject=((IControllerSourceLease)application!).Subject(method);
            return Live?subject:null;
        }
    }
    ControllerAsyncSourceSubject? IControllerSourceLease.AsyncSubject(MethodInfo method)
    {
        lock(sync) {
            if(!started||!Live)return null;
            var subject=((IControllerSourceLease)application!).AsyncSubject(method);
            return Live?subject:null;
        }
    }
    internal async Task<ControllerEntryResult> RunAsync(string[] arguments)
    {
        string[] copy;
        lock(sync) {
            if(!Live)return new("UNVERIFIED","UNVERIFIED_RW_S2_APPLICATION_ADMISSION_CLOSED");
            if(started) {Dispose();return new("TRACE_STOPPED","TRACE_STOPPED_RW_S2_APPLICATION_ADMISSION_REPLAY");}
            if(arguments==null)return new("UNVERIFIED","UNVERIFIED_RW_S2_APPLICATION_ADMISSION_ARGUMENTS");
            copy=arguments.ToArray();started=true;
        }
        ControllerEntryResult result;
        try {result=await entry!.RunAsync(copy).ConfigureAwait(false);}
        catch {result=new("UNVERIFIED","UNVERIFIED_RW_S2_APPLICATION_ADMISSION_FAILED");}
        lock(sync) {
            if(!Live)result=new("UNVERIFIED","UNVERIFIED_RW_S2_APPLICATION_ADMISSION_REVOKED");
            // Main completion closes this executable source lifetime, even on
            // success. Retained readers cannot certify a later invocation.
            finished=true;Dispose();return result;
        }
    }
    static InvalidOperationException Refuse()=>new("UNVERIFIED_RW_S2_APPLICATION_ADMISSION");
    public void Dispose()
    {
        lock(sync) {if(closed)return;closed=true;application?.Dispose();entry?.Dispose();build?.Dispose();}
    }
}
