using System;
using System.Collections.Generic;
using System.Linq;

namespace Trace.RuntimeWitness.RazorSpike
{
    // Physical CLR calls are observations, never template/output/node authority.
    // Only the native producer adapter supplies these records; no JSON ingestion.
    internal readonly struct PhysicalCall
    {
        internal readonly ulong Sequence, Invocation, Parent;
        internal readonly uint Target, Thread, Phase, Outcome;
        internal PhysicalCall(ulong sequence, ulong invocation, ulong parent,
            uint target, uint thread, uint phase, uint outcome)
        { Sequence=sequence; Invocation=invocation; Parent=parent; Target=target;
          Thread=thread; Phase=phase; Outcome=outcome; }
    }

    internal enum EmitterKind
    {
        PageKickoff=1, PageContinuation=2, LiteralWrite=3, EncodedWrite=4,
        TagHelperRun=5, TagHelperProcess=6, RawContentWrite=7,
        BufferAppend=8, BufferMove=9, BufferWrite=10
    }

    internal sealed class PhysicalOccurrence
    {
        internal ulong Invocation { get; }
        internal ulong Parent { get; }
        internal uint Thread { get; }
        internal EmitterKind Kind { get; }
        internal uint Outcome { get; }
        internal PhysicalOccurrence(PhysicalCall start, EmitterKind kind, uint outcome)
        { Invocation=start.Invocation; Parent=start.Parent; Thread=start.Thread;
          Kind=kind; Outcome=outcome; }
    }

    internal sealed class RazorPhysicalSubtree
    {
        internal const int MaxEvents=8192, MaxTargets=32, MaxThreads=64, MaxDepth=64;
        private readonly PhysicalOccurrence[] occurrences;
        internal bool Valid { get; }
        internal string Code { get; }
        // Deliberately no source span, response range, raw node, or CONFIRMED API.
        internal string State => Valid ? "OBSERVED" : "UNVERIFIED";
        internal string Scope => "PHYSICAL_CLR_CALLS_ONLY";
        internal int Count => occurrences.Length;

        private RazorPhysicalSubtree(bool valid, string code, PhysicalOccurrence[] values)
        { Valid=valid; Code=code; occurrences=values; }

        internal static RazorPhysicalSubtree Read(PhysicalCall[] records,
            IReadOnlyDictionary<uint,EmitterKind> targets, bool nativeRecording, uint nativeFault)
        {
            RazorPhysicalSubtree Reject(string code) => new RazorPhysicalSubtree(false,code,Array.Empty<PhysicalOccurrence>());
            if(!nativeRecording || nativeFault!=0) return Reject("RAZOR_NATIVE_PRODUCER_UNAVAILABLE");
            if(records==null || targets==null || records.Length==0 || records.Length>MaxEvents ||
                targets.Count==0 || targets.Count>MaxTargets || targets.Any(p=>p.Key==0 || !Enum.IsDefined(typeof(EmitterKind),p.Value)))
                return Reject("RAZOR_PHYSICAL_LIMIT_OR_SCHEMA");
            var threads=new Dictionary<uint,Stack<PhysicalCall>>();
            var seen=new HashSet<ulong>();
            var completed=new List<PhysicalOccurrence>();
            ulong sequence=0;
            foreach(var record in records) {
                if(record.Sequence!=++sequence || record.Invocation==0 || record.Thread==0 ||
                    !targets.ContainsKey(record.Target) || record.Phase<1 || record.Phase>2 || record.Outcome>1 ||
                    record.Phase==1 && record.Outcome!=0)
                    return Reject("RAZOR_PHYSICAL_SEQUENCE_OR_SCHEMA");
                if(!threads.TryGetValue(record.Thread,out var stack)) {
                    if(threads.Count==MaxThreads) return Reject("RAZOR_PHYSICAL_LIMIT_OR_SCHEMA");
                    stack=new Stack<PhysicalCall>(); threads.Add(record.Thread,stack);
                }
                if(record.Phase==1) {
                    if(!seen.Add(record.Invocation) || stack.Count==MaxDepth ||
                        record.Parent!=(stack.Count==0?0:stack.Peek().Invocation))
                        return Reject("RAZOR_PHYSICAL_PARENT_OR_REPLAY");
                    stack.Push(record);
                } else {
                    if(stack.Count==0) return Reject("RAZOR_PHYSICAL_STOP_WITHOUT_START");
                    var start=stack.Pop();
                    if(start.Invocation!=record.Invocation || start.Parent!=record.Parent || start.Target!=record.Target)
                        return Reject("RAZOR_PHYSICAL_STOP_MISMATCH");
                    completed.Add(new PhysicalOccurrence(start,targets[start.Target],record.Outcome));
                }
            }
            if(threads.Values.Any(stack=>stack.Count!=0)) return Reject("RAZOR_PHYSICAL_INCOMPLETE");
            return new RazorPhysicalSubtree(true,"RAZOR_PHYSICAL_CALLS_OBSERVED",completed.ToArray());
        }

        internal PhysicalOccurrence[] Calls(EmitterKind kind) => Valid
            ? occurrences.Where(value=>value.Kind==kind).ToArray() : Array.Empty<PhysicalOccurrence>();

        internal PhysicalOccurrence[] Descendants(ulong parent)
        {
            if(!Valid || parent==0 || !occurrences.Any(value=>value.Invocation==parent))
                return Array.Empty<PhysicalOccurrence>();
            var children=new HashSet<ulong> {parent};
            bool changed;
            do { changed=false; foreach(var value in occurrences)
                if(children.Contains(value.Parent) && children.Add(value.Invocation)) changed=true;
            } while(changed);
            return occurrences.Where(value=>value.Invocation!=parent && children.Contains(value.Invocation)).ToArray();
        }
    }
}
