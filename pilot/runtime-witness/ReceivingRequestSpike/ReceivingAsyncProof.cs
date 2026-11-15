using System.Reflection;
using System.Runtime.CompilerServices;
using Microsoft.AspNetCore.Mvc;

namespace Trace.ReceivingRequestSpike;

// Native identities only. The caller separately closes compiler/PDB/source,
// selected MVC endpoint, receiving lifetime and browser/transport authority.
internal static class ReceivingAsyncProof
{
    internal static readonly MethodInfo Builder=typeof(AsyncTaskMethodBuilder<>).GetMethod("GetStateMachineBox",BindingFlags.NonPublic|BindingFlags.Static)!;
    static readonly Type Box=typeof(AsyncTaskMethodBuilder<>).GetNestedTypes(BindingFlags.NonPublic|BindingFlags.Public)
        .Single(t=>t.Name.StartsWith("AsyncStateMachineBox`",StringComparison.Ordinal));
    internal static readonly MethodInfo[] Dispatchers=Box.GetMethods(BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.DeclaredOnly)
        .Where(m=>m.Name=="MoveNext").OrderBy(m=>m.GetParameters().Length).ToArray();
    internal static readonly MethodInfo Completion=typeof(Task<IActionResult>).GetMethod("TrySetResult",BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.DeclaredOnly)!;

    internal static bool InlineTailClosed(NativeParserAuthority.CompletionWindow window,NativeParserAuthority.AsyncRecord[] completes,
        NativeParserAuthority.AsyncRecord[] body,NativeParserAuthority.AsyncRecord[] boundary)
    {
        bool Pair(NativeParserAuthority.AsyncRecord[] records,ulong id)=>id!=0&&records.Length==2&&
            records.Count(r=>r.Event.Phase==1)==1&&records.Count(r=>r.Event.Phase==2&&r.Event.Outcome==0)==1&&
            records.All(r=>r.Event.Id==id&&r.Root==window.Root&&r.Box==window.Box&&r.Epoch==window.Epoch&&
                r.Relation==1&&r.Event.Thread==window.Thread)&&records[0].Event.Target==records[1].Event.Target&&
            records[0].Event.Parent==records[1].Event.Parent;
        if(window.Sequence==0||window.Root==0||window.Box==0||window.Epoch==0||window.Thread==0||
            !Pair(completes,window.Invocation)||!Pair(boundary,window.UnwindInvocation)||
            !Pair(body,completes.Single(r=>r.Event.Phase==1).Event.Parent))return false;
        ulong Begin(NativeParserAuthority.AsyncRecord[] r)=>r.Single(e=>e.Event.Phase==1).Event.Sequence;
        ulong End(NativeParserAuthority.AsyncRecord[] r)=>r.Single(e=>e.Event.Phase==2).Event.Sequence;
        return Begin(boundary)<Begin(body)&&Begin(body)<Begin(completes)&&Begin(completes)<=window.Sequence&&
            window.Sequence<End(completes)&&End(completes)<End(body)&&End(body)<End(boundary);
    }

    internal static MethodOccurrence? Read(NativeParserAuthority authority,ulong request,ulong root,ulong completionSequence,
        NativeParserAuthority.CompletionWindow[] inlineCompletions,MethodInfo kickoff,MethodInfo body,IReadOnlySet<uint> controllers)
    {
        uint action=authority.TargetFor(kickoff),move=authority.TargetFor(body),builder=authority.TargetFor(Builder),completion=authority.TargetFor(Completion);
        var boxes=Dispatchers.Select(authority.TargetFor).ToArray();
        if(completionSequence==0||action==0||move==0||builder==0||completion==0||boxes.Length!=2||boxes.Contains(0u)||
            kickoff.ReturnType!=typeof(Task<IActionResult>))return null;
        var owners=authority.OwnerRecords();var events=authority.AsyncRecords();
        bool Pair(NativeParserAuthority.AsyncRecord[] pair)=>pair.Length==2&&pair.Count(r=>r.Event.Phase==1)==1&&
            pair.Count(r=>r.Event.Phase==2&&r.Event.Outcome==0)==1&&pair.All(r=>r.Relation==1&&r.Root==root&&r.Epoch!=0)&&
            pair.Select(r=>r.Epoch).Distinct().Count()==1&&pair[0].Event.Target==pair[1].Event.Target&&
            pair[0].Event.Id==pair[1].Event.Id&&
            pair[0].Event.Parent==pair[1].Event.Parent&&pair[0].Event.Thread==pair[1].Event.Thread&&
            pair.Single(r=>r.Event.Phase==1).Event.Sequence<pair.Single(r=>r.Event.Phase==2).Event.Sequence;
        var roots=owners.Where(r=>r.Event.Id==root).ToArray();
        if(roots.Length!=2||roots.Any(r=>r.Root!=root||r.Relation!=1||r.Lifetime!=2||r.Event.Outcome!=0)||
            roots.Count(r=>r.Event.Phase==1)!=1||roots.Count(r=>r.Event.Phase==2)!=1)return null;
        var actions=events.Where(r=>r.Root==root&&r.Event.Target==action).GroupBy(r=>r.Event.Id).ToArray();
        if(actions.Length!=1)return null;
        var pair=actions[0].ToArray();if(!Pair(pair))return null;
        var start=pair.Single(r=>r.Event.Phase==1);var end=pair.Single(r=>r.Event.Phase==2);
        var ownerPair=owners.Where(r=>r.Event.Id==start.Event.Id).ToArray();
        if(end.Box==0||ownerPair.Length!=2||ownerPair.Any(r=>r.Root!=root||r.Relation!=2||r.Lifetime!=2)||
            start.Event.Sequence<=roots.Single(r=>r.Event.Phase==1).Event.Sequence||
            end.Event.Sequence>=roots.Single(r=>r.Event.Phase==2).Event.Sequence)return null;
        ulong box=end.Box;uint epoch=end.Epoch;
        var completes=events.Where(e=>e.Box==box&&e.Event.Target==completion).ToArray();
        if(!Pair(completes)||completes.Any(e=>e.Epoch!=epoch)||completes.Min(e=>e.Event.Sequence)<=end.Event.Sequence)return null;
        var finish=completes.Single(e=>e.Event.Phase==1);
        var windows=inlineCompletions.Where(w=>w.Invocation==finish.Event.Id&&w.Root==root&&w.Box==box&&
            w.Epoch==epoch&&w.Thread==finish.Event.Thread&&w.Sequence==completionSequence).ToArray();
        if(windows.Length>1)return null;
        bool inline=windows.Length==1;
        if(finish.Event.Sequence>completionSequence||(!inline&&completes.Any(e=>e.Event.Sequence>completionSequence)))return null;
        var bodies=events.Where(r=>r.Root==root&&r.Event.Target==move).GroupBy(r=>r.Event.Id).Select(g=>g.ToArray()).ToArray();
        if(bodies.Length<2||bodies.Any(p=>!Pair(p)||p.Any(e=>e.Epoch!=epoch||
            (e.Event.Sequence>completionSequence&&(!inline||e.Event.Phase==1||e.Event.Id!=finish.Event.Parent)))))return null;
        var first=bodies.Where(p=>p[0].Event.Parent==start.Event.Id).ToArray();
        if(first.Length!=1||first[0].Any(e=>e.Box!=start.Box)||
            first[0].Min(e=>e.Event.Sequence)<=start.Event.Sequence||first[0].Max(e=>e.Event.Sequence)>=end.Event.Sequence)return null;
        // Every resumed compiled body must be called by this exact box's CLR
        // dispatcher; manually invoked MoveNext/delegates never qualify.
        foreach(var p in bodies.Where(p=>!ReferenceEquals(p,first[0]))) {
            if(p.Any(e=>e.Box!=box)||p.Min(e=>e.Event.Sequence)<=end.Event.Sequence)return null;
            var caller=events.Where(e=>e.Event.Id==p[0].Event.Parent).ToArray();
            int index=caller.Length==2?Array.IndexOf(boxes,caller[0].Event.Target):-1;
            if(index<0||!Pair(caller)||caller.Any(e=>e.Box!=box||e.Epoch!=epoch)||
                caller.Min(e=>e.Event.Sequence)>=p.Min(e=>e.Event.Sequence)||caller.Max(e=>e.Event.Sequence)<=p.Max(e=>e.Event.Sequence)||
                !authority.RuntimeDispatch(caller[0].Event.Id,Dispatchers[index]))return null;
        }
        var last=bodies.Where(p=>p[0].Event.Id==finish.Event.Parent).ToArray();
        if(last.Length!=1||last[0].Any(e=>e.Box!=box)||
            last[0].Min(e=>e.Event.Sequence)>=finish.Event.Sequence||
            last[0].Max(e=>e.Event.Sequence)<=completes.Max(e=>e.Event.Sequence))return null;
        if(inline) {
            var boundary=events.Where(e=>e.Event.Id==windows[0].UnwindInvocation).ToArray();
            int index=boundary.Length==2?Array.IndexOf(boxes,boundary[0].Event.Target):-1;
            if(index<0||!InlineTailClosed(windows[0],completes,last[0],boundary)||
                !authority.RuntimeDispatch(windows[0].UnwindInvocation,Dispatchers[index]))return null;
        }
        // A second controller may only be a helper inside this selected route
        // action's actual body. A sibling action cannot choose a winner.
        var selectedIds=bodies.SelectMany(p=>p).Select(e=>e.Event.Id).ToHashSet();
        foreach(var other in events.Where(e=>e.Root==root&&controllers.Contains(e.Event.Target)&&e.Event.Target!=action&&e.Event.Phase==1)) {
            // Inline MVC/middleware continuations remain physically nested
            // inside TrySetResult. They are not helpers called by this body.
            // Only the immediate native body parent admits a controller helper.
            if(!selectedIds.Contains(other.Event.Parent))return null;
        }
        // Native sequence channels must still represent these exact subjects.
        if(!authority.Live()||!authority.MatchesTarget(action,kickoff)||!authority.MatchesTarget(move,body)||
            !authority.AsyncRecords().SequenceEqual(events)||!authority.OwnerRecords().SequenceEqual(owners))return null;
        return new(request,start.Event.Id,action,0);
    }
}
