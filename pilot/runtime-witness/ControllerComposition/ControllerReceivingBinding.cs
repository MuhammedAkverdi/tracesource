using System.Reflection;
using Trace.ReceivingRequestSpike;

namespace Trace.RuntimeWitness.ControllerComposition;

// A live host-local observation, never a root certificate or wire receipt.
internal sealed record ControllerReceivingSubject(ReceiveRecord Request,MethodOccurrence Invocation,
    MethodInfo Method,ControllerSourceSubject Source);

// Shared by the actual application reader and the bounded fixture composer.
// Native target indices retain their launch positions (including non-controller
// bootstrap markers); filtering or reindexing the launch map is unsafe.
internal sealed class ControllerReceivingBinding
{
    readonly ReceivingRequestRuntime receiver;
    readonly IControllerSourceLease source;
    readonly Dictionary<uint,MethodInfo> targets;
    internal ControllerReceivingBinding(ReceivingRequestRuntime receiver,IControllerSourceLease source,
        IReadOnlyDictionary<uint,MethodInfo> targets)
    {
        this.receiver=receiver;this.source=source;this.targets=new(targets);
        if(this.targets.Count is <1 or >32||this.targets.Keys.Any(k=>k==0)||this.targets.Values.Any(m=>m==null))
            throw new ArgumentException("CONTROLLER_TARGET_MAP_INVALID");
    }
    internal ControllerReceivingSubject? Read(ulong requestId)
    {
        if(!source.Live)return null;
        var requests=receiver.Snapshot().Where(r=>r.Request==requestId).ToArray();
        if(requests.Length!=1||requests[0].State!=ReceiveState.Completed||requests[0].Outcome!=0)return null;
        var action=receiver.ActionFor(requestId);
        if(action==null)return null;
        if(!ReceivingRequestRuntime.IsSynchronousAction(action))return ReadAsync(requests[0],action);
        // Count all launch-selected controller invocations before source lookup.
        // Missing source must not erase an ambiguous executed sibling.
        var pairs=receiver.MethodOccurrences(targets.Keys.ToHashSet()).Where(p=>p.Request==requestId).ToArray();
        if(pairs.Length!=1||!targets.TryGetValue(pairs[0].Target,out var method)||
            !receiver.NativeMethodMatches(pairs[0].Target,method))return null;
        if(action==null||!ReceivingRequestRuntime.IsSynchronousAction(action)||
            !ReferenceEquals(action.Module,method.Module)||action.MetadataToken!=method.MetadataToken)return null;
        var subject=source.Subject(method);
        if(subject==null||!source.Live||!receiver.NativeMethodMatches(pairs[0].Target,method))return null;
        // Re-read request/native lifetimes after source verification.
        if(!receiver.Snapshot().Contains(requests[0])||
            !receiver.MethodOccurrences(targets.Keys.ToHashSet()).Contains(pairs[0])||
            !source.Live||source.Subject(method)!=subject)return null;
        return new(requests[0],pairs[0],method,subject);
    }
    ControllerReceivingSubject? ReadAsync(ReceiveRecord request,MethodInfo action)
    {
        var selected=targets.Where(t=>ReferenceEquals(t.Value.Module,action.Module)&&t.Value.MetadataToken==action.MetadataToken).ToArray();
        if(selected.Length!=1||!receiver.NativeMethodMatches(selected[0].Key,action))return null;
        var subject=source.AsyncSubject(action);
        if(subject==null||subject.Mvid!=action.Module.ModuleVersionId||subject.KickoffToken!=action.MetadataToken)return null;
        MethodInfo? move;
        try {move=action.Module.ResolveMethod(subject.MoveNextToken) as MethodInfo;}catch{return null;}
        if(move==null)return null;
        var controllers=targets.Where(t=>typeof(Microsoft.AspNetCore.Mvc.ControllerBase).IsAssignableFrom(t.Value.DeclaringType))
            .Select(t=>t.Key).ToHashSet();
        var invocation=receiver.AsyncMethodOccurrence(request.Request,action,move,controllers);
        if(invocation==null||!source.Live||source.AsyncSubject(action)!=subject||
            !receiver.Snapshot().Contains(request)||receiver.ActionFor(request.Request)!=action||
            receiver.AsyncMethodOccurrence(request.Request,action,move,controllers)!=invocation)return null;
        return new(request,invocation.Value,action,subject.Source);
    }
}
