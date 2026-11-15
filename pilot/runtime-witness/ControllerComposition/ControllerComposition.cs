using System.Reflection;
using Trace.ReceivingRequestSpike;

namespace Trace.RuntimeWitness.ControllerComposition;

// Trusted-host seam only. Implementations must re-read their own authenticated
// native root/transport/lifetime/process collectors; no wire/JSON implementation
// is supplied. NAV integration uses this same seam, without weakening A6.
internal sealed record OwnedFixtureControllerProof(Guid Session,Guid Interaction,Guid RequestInstance,Guid ProcessInstance,
    ulong ReceivingRequest,ulong Connection,uint Ordinal,ulong Invocation,Guid Mvid,int MethodToken,
    string SourceHash,int SourceStart,int SourceLength,uint Outcome,string SourceDocument="controller.cs")
{
    public string AuthorityScope=>"OWNED_FIXTURE_K1_COMPOSITION";
}
internal sealed record ControllerDecision(string State,string Code,OwnedFixtureControllerProof? Proof=null);

// One local receiving-runtime epoch, one immutable host launch method map.
// A returned object is a live read handle, not a serializable authority receipt.
internal sealed class ControllerComposer : IDisposable
{
    readonly object sync=new();
    readonly Guid session,process;
    readonly ReceivingRequestRuntime receiver;
    readonly IControllerSourceLease source;
    readonly Dictionary<uint,MethodInfo> targets;
    readonly ControllerReceivingBinding binding;
    readonly Dictionary<Guid,(ITrustedBrowserRequest Root,BrowserRequestIdentity Identity,RootAuthority Authority)> roots=[];
    readonly Dictionary<ITrustedBrowserRequest,Guid> rootReferences=new(ReferenceEqualityComparer.Instance);
    readonly Dictionary<Guid,ControllerDecision> terminal=[];
    readonly Dictionary<(string,string),Guid> identities=[];
    readonly HashSet<Guid> revoked=[];
    readonly int capacity;
    bool closed;
    internal ControllerComposer(Guid session,Guid process,ReceivingRequestRuntime receiver,IControllerSourceLease source,
        IReadOnlyList<MethodInfo> hostLaunchTargets,int capacity=256)
        :this(session,process,receiver,source,hostLaunchTargets.Select((m,i)=>(m,i)).ToDictionary(x=>(uint)x.i+1,x=>x.m),capacity) { }
    internal ControllerComposer(Guid session,Guid process,ReceivingRequestRuntime receiver,IControllerSourceLease source,
        IReadOnlyDictionary<uint,MethodInfo> hostLaunchTargets,int capacity=256)
    {
        if(session==Guid.Empty||process==Guid.Empty||capacity is <1 or >4096)throw new ArgumentException("CONTROLLER_EPOCH_INVALID");
        this.session=session;this.process=process;this.receiver=receiver;this.source=source;this.capacity=capacity;
        targets=new(hostLaunchTargets);
        binding=new(receiver,source,targets);
    }
    internal ControllerDecision Read(ITrustedBrowserRequest root)
    {
        lock(sync) {
            if(closed)return Stop("PROCESS_EPOCH");
            var id=root.Identity;
            if(rootReferences.TryGetValue(root,out var registered)&&
                (roots[registered].Identity!=id||roots[registered].Authority!=root.Authority)) {
                revoked.Add(registered);revoked.Add(id.RequestInstance);return Stop("ROOT_REPLAY");
            }
            if(id.Session!=session||id.ProcessInstance!=process)return Stop("PROCESS_EPOCH");
            if(new[]{id.Interaction,id.Arm,id.BrowserTarget,id.Frame,id.Document,id.RequestInstance}.Any(v=>v==Guid.Empty)||
                id.Generation<0||id.Attempt<1||id.Hop!=0||!Hex(id.Trace,32)||!Hex(id.Parent,16))return Missing("ROOT_SCOPE");
            if(roots.TryGetValue(id.RequestInstance,out var previous)) {
                if(!ReferenceEquals(previous.Root,root)||previous.Identity!=id||previous.Authority!=root.Authority) {revoked.Add(id.RequestInstance);return Stop("ROOT_REPLAY");}
            } else {
                if(roots.Count>=capacity)return Missing("CAPACITY");
                roots.Add(id.RequestInstance,(root,id,root.Authority));
                rootReferences.Add(root,id.RequestInstance);
                if(identities.TryGetValue((id.Trace,id.Parent),out var other)) {revoked.Add(other);revoked.Add(id.RequestInstance);}
                else identities.Add((id.Trace,id.Parent),id.RequestInstance);
            }
            if(revoked.Contains(id.RequestInstance))return Stop("ROOT_REPLAY");
            if(terminal.TryGetValue(id.RequestInstance,out var rejection))return rejection;
            var state=root.Read();
            if(state==RootState.Stopped) {revoked.Add(id.RequestInstance);return Stop("ROOT_REVOKED");}
            if(state==RootState.Unverified)return terminal[id.RequestInstance]=Missing("ROOT_LIFETIME");
            if(state!=RootState.Complete)return Missing("ROOT_LIFETIME");
            if(root.Authority==RootAuthority.Unavailable)return Missing("ROOT_CAPABILITY");
            var requests=receiver.Subjects(id.Trace,id.Parent);
            if(requests.Length>1||requests.Any(r=>r.Replayed)) {revoked.Add(id.RequestInstance);return Stop("TRANSPORT_REPLAY");}
            if(requests.Length!=1||requests[0].Request.State!=ReceiveState.Completed)return Missing("RECEIVING_LIFETIME");
            var request=requests[0];
            if(request.Request.Outcome!=0)return Missing("RECEIVING_REQUEST_FAULT");
            var candidate=binding.Read(request.Request.Request);
            if(candidate==null)return Missing("CONTROLLER_INVOCATION");
            var pair=candidate.Invocation;var executed=candidate.Method;
            if(request.Action is not { } action||!SameMethod(action,executed))return Missing("ACTION_METHOD_MISMATCH");
            var subject=candidate.Source;
            // The spike is not an independently certified CLR/S1 product
            // capability. Only the explicitly bounded owned-fixture contract
            // can close here; product admission remains fail-closed.
            if(root.Authority!=RootAuthority.OwnedFixture)return Missing("INVOCATION_CAPABILITY");
            // Recheck revocable roots/source after native and source reads.
            if(root.Read()!=RootState.Complete||root.Identity!=id||root.Authority!=RootAuthority.OwnedFixture||!source.Live||
                !receiver.NativeMethodMatches(pair.Target,executed)||binding.Read(request.Request.Request)!=candidate)return Missing("EVIDENCE_REVOKED");
            return new("CONFIRMED","RW_S2_CONTROLLER_WEB_OWNED_FIXTURE",new(id.Session,id.Interaction,id.RequestInstance,id.ProcessInstance,
                request.Request.Request,request.Request.Connection,request.Request.Ordinal,pair.Invocation,
                executed.Module.ModuleVersionId,executed.MetadataToken,subject.Hash,subject.Start,subject.Length,pair.Outcome,subject.Document));
        }
    }
    static bool SameMethod(MethodInfo left,MethodInfo right)=>ReferenceEquals(left.Module,right.Module)&&left.MetadataToken==right.MetadataToken;
    static bool Hex(string text,int length)=>text!=null&&text.Length==length&&text.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f')&&text.Any(c=>c!='0');
    static ControllerDecision Missing(string suffix)=>new("UNVERIFIED","UNVERIFIED_RW_S2_"+suffix);
    static ControllerDecision Stop(string suffix)=>new("TRACE_STOPPED","TRACE_STOPPED_RW_S2_"+suffix);
    public void Dispose(){lock(sync)closed=true;}
}
