using System.Collections.Immutable;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using Microsoft.AspNetCore.Razor.TagHelpers;

namespace Trace.RuntimeWitness.CompilerSpike;

internal sealed record NativeHelperMethodInvocation(string Role, HelperMethodSubject Method,
    ulong Invocation, ulong Parent, ulong StartSequence, ulong StopSequence);
internal sealed record NativeHelperInvocationSubject(string State, string Code,
    ImmutableArray<NativeHelperMethodInvocation> Methods)
{
    internal string Coverage => "SYNCHRONOUS_SELECTED_METHOD_LIFETIMES_ONLY";
    internal bool ProducerAuthenticated => false;
    internal bool DependencyClosureCertified => false;
    internal bool OutputClosureCertified => false;
}

// Opt-in, native START/STOP observation only. The immutable native launch targets
// and exact parent invocation bind calls to THIS wrapper. No supplied events,
// timestamps, thread joins or nearest method/sequence matching. Global ambiguity
// rejects only this observation; arbitrary async continuation is unsupported.
// Loading a library here does not authenticate the host/profiler/application.
internal static unsafe class NativeHelperInvocation
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Event
    {
        internal ulong Sequence, Invocation, Parent;
        internal uint Target, Thread, Phase, Outcome;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Frame { internal Guid Mvid; internal uint Token, Offset, Flags, Reserved; }
    private sealed record Snapshot(Event[] Events, Event Anchor);
    private static readonly MethodInfo init = typeof(NativeHelperInvocation).GetMethod(nameof(InvokeInit), BindingFlags.Static | BindingFlags.NonPublic)!;
    private static readonly MethodInfo process = typeof(NativeHelperInvocation).GetMethod(nameof(InvokeProcess), BindingFlags.Static | BindingFlags.NonPublic)!;
    private static readonly MethodInfo reader = typeof(NativeHelperInvocation).GetMethod(nameof(Read), BindingFlags.Static | BindingFlags.NonPublic)!;
    private static IntPtr library, read, state, fault, target, callsite;
    private static readonly object sync = new();
    private static readonly Dictionary<NativeHelperInvocationSubject, Event> issued = new(ReferenceEqualityComparer.Instance);
    internal static bool Enabled => library != IntPtr.Zero;
    internal static void Enable(string path)
    {
        lock (sync) {
            if (Enabled) throw new InvalidOperationException("G8_HELPER_NATIVE_ALREADY_ENABLED");
            var loaded = NativeLibrary.Load(Path.GetFullPath(path));
            try {
                read = NativeLibrary.GetExport(loaded, "SpikeRead");
                state = NativeLibrary.GetExport(loaded, "SpikeState");
                fault = NativeLibrary.GetExport(loaded, "SpikeFault");
                target = NativeLibrary.GetExport(loaded, "SpikeTargetSubject");
                callsite = NativeLibrary.GetExport(loaded, "SpikeCallsite");
                library = loaded;
            } catch { NativeLibrary.Free(loaded); throw; }
        }
    }
    internal static MethodInfo[] Anchors => [init, process];
    private static NativeHelperInvocationSubject Reject(string code) => new("UNVERIFIED", code, []);
    private static HelperMethodSubject Subject(MethodInfo method) => new(method.Module.ModuleVersionId, method.MetadataToken);
    private static bool Healthy() => ((delegate* unmanaged[Cdecl]<uint>)state)() == 1 &&
        ((delegate* unmanaged[Cdecl]<uint>)fault)() == 0;
    private static uint Target(MethodInfo method)
    {
        uint match = 0;
        for (uint i = 1; i <= 32; i++) {
            Frame frame = default;
            if (((delegate* unmanaged[Cdecl]<uint, Frame*, uint>)target)(i, &frame) != 1) continue;
            if (frame.Mvid != method.Module.ModuleVersionId || frame.Token != method.MetadataToken) continue;
            if (match != 0 || frame.Reserved != 0 || frame.Flags != 1) return 0;
            match = i;
        }
        return match;
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static Snapshot? Read(MethodInfo anchor)
    {
        lock (sync) {
            if (!Enabled || !Healthy() || Marshal.SizeOf<Event>() != 40 || Marshal.SizeOf<Frame>() != 32) return null;
            Frame* frames = stackalloc Frame[2]; uint frameCount = 0;
            if (((delegate* unmanaged[Cdecl]<Frame*, uint, uint, uint*, uint>)callsite)(frames, 2, 2, &frameCount) != 0 ||
                frameCount != 2 || frames[0].Reserved != 0 || frames[1].Reserved != 0 ||
                frames[0].Mvid != reader.Module.ModuleVersionId || frames[0].Token != reader.MetadataToken ||
                frames[1].Mvid != anchor.Module.ModuleVersionId || frames[1].Token != anchor.MetadataToken) return null;
            uint anchorTarget = Target(anchor);
            if (anchorTarget == 0) return null;
            var buffer = new Event[8192]; uint count;
            fixed (Event* destination = buffer) count = ((delegate* unmanaged[Cdecl]<Event*, uint, uint>)read)(destination, 8192);
            if (count == 0 || count > 8192 || !Healthy()) return null;
            var events = buffer[..checked((int)count)];
            var open = new Dictionary<ulong, Event>(); var seen = new HashSet<ulong>();
            foreach (var e in events) {
                if (e.Sequence == 0 || e.Sequence != (ulong)seen.Count + 1 || e.Invocation == 0 ||
                    e.Target is < 1 or > 32 || e.Thread == 0 || e.Outcome > 1 || !seen.Add(e.Sequence)) return null;
                if (e.Phase == 1) {
                    if (e.Outcome != 0 || !open.TryAdd(e.Invocation, e) ||
                        e.Parent != 0 && !open.ContainsKey(e.Parent)) return null;
                } else if (e.Phase == 2) {
                    if (!open.Remove(e.Invocation, out var start) || start.Parent != e.Parent ||
                        start.Target != e.Target || start.Thread != e.Thread || open.Values.Any(c => c.Parent == e.Invocation)) return null;
                } else return null;
            }
            var anchors = open.Values.Where(e => e.Target == anchorTarget).ToArray();
            return anchors.Length == 1 ? new(events, anchors[0]) : null;
        }
    }
    private static NativeHelperInvocationSubject Complete(Snapshot? before, Snapshot? after,
        (string Role, MethodInfo Method)[] methods)
    {
        if (before == null || after == null || !before.Anchor.Equals(after.Anchor) || !Healthy() ||
            before.Events.Length > after.Events.Length || !before.Events.SequenceEqual(after.Events.Take(before.Events.Length)))
            return Reject("G8_HELPER_NATIVE_ANCHOR_UNAVAILABLE");
        var rows = ImmutableArray.CreateBuilder<NativeHelperMethodInvocation>();
        ulong parent = before.Anchor.Invocation;
        foreach (var method in methods) {
            uint selected = Target(method.Method);
            if (selected == 0) return Reject("G8_HELPER_NATIVE_TARGET_UNAVAILABLE");
            var starts = after.Events.Skip(before.Events.Length).Where(e => e.Phase == 1 && e.Parent == parent).ToArray();
            if (starts.Length != 1 || starts[0].Target != selected) return Reject("G8_HELPER_NATIVE_CALLSET_MISMATCH");
            var stops = after.Events.Where(e => e.Invocation == starts[0].Invocation && e.Phase == 2).ToArray();
            if (stops.Length != 1 || stops[0].Outcome != 0 || stops[0].Sequence <= starts[0].Sequence)
                return Reject("G8_HELPER_NATIVE_LIFETIME_UNAVAILABLE");
            rows.Add(new(method.Role, Subject(method.Method), starts[0].Invocation, parent, starts[0].Sequence, stops[0].Sequence));
            parent = starts[0].Invocation;
        }
        var allowed = rows.Select(r => r.Invocation).ToHashSet();
        if (after.Events.Skip(before.Events.Length).Any(e => (e.Parent == before.Anchor.Invocation || allowed.Contains(e.Parent)) && !allowed.Contains(e.Invocation)))
            return Reject("G8_HELPER_NATIVE_CALLSET_MISMATCH");
        var result = new NativeHelperInvocationSubject("PROVEN", "G8_HELPER_NATIVE_SELECTED_SYNC_LIFETIMES", rows.ToImmutable());
        lock (sync) {
            if (issued.Count >= 8192) return Reject("G8_HELPER_NATIVE_LEASE_CAPACITY");
            issued.Add(result, before.Anchor);
        }
        return result;
    }
    // Retained snapshots are not authority. Only the exact privately-issued
    // object can be reread against the SAME healthy native history, targets and
    // closed wrapper lifetime. Fault/replay/copied object stays unavailable.
    internal static NativeHelperInvocationSubject? Recheck(NativeHelperInvocationSubject? subject)
    {
        if (subject == null || subject.State != "PROVEN") return subject;
        lock (sync) {
            bool valid = Enabled && Healthy() && issued.TryGetValue(subject, out var anchor);
            var buffer = new Event[8192]; uint count = 0;
            if (valid) fixed (Event* destination = buffer) count = ((delegate* unmanaged[Cdecl]<Event*, uint, uint>)read)(destination, 8192);
            valid &= count is > 0 and <= 8192 && Healthy();
            if (valid) {
                anchor = issued[subject];
                var events = buffer[..checked((int)count)];
                var anchors = events.Where(e => e.Invocation == anchor.Invocation).ToArray();
                valid = anchors.Length == 2 && anchors[0].Equals(anchor) && anchors[1].Phase == 2 && anchors[1].Outcome == 0 &&
                    anchors[1].Target == anchor.Target && anchors[1].Parent == anchor.Parent && anchors[1].Thread == anchor.Thread;
                foreach (var row in subject.Methods) {
                    var pair = events.Where(e => e.Invocation == row.Invocation).ToArray();
                    Frame frame = default;
                    valid &= pair.Length == 2 && pair[0].Phase == 1 && pair[1].Phase == 2 && pair[1].Outcome == 0 &&
                        pair[0].Sequence == row.StartSequence && pair[1].Sequence == row.StopSequence &&
                        pair[0].Parent == row.Parent && pair[1].Parent == row.Parent && pair[0].Target == pair[1].Target &&
                        pair[0].Thread == pair[1].Thread && pair[0].Sequence > anchor.Sequence &&
                        anchors.Length == 2 && pair[1].Sequence < anchors[1].Sequence;
                    if (pair.Length != 2 || ((delegate* unmanaged[Cdecl]<uint, Frame*, uint>)target)(pair[0].Target, &frame) != 1 ||
                        frame.Mvid != row.Method.Mvid || frame.Token != row.Method.Token || frame.Flags != 1 || frame.Reserved != 0) valid = false;
                }
            }
            if (valid && Healthy()) return subject;
            issued.Remove(subject);
            return Reject("G8_HELPER_NATIVE_RETAINED_HISTORY_UNAVAILABLE");
        }
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    internal static NativeHelperInvocationSubject InvokeInit(ITagHelper helper, TagHelperContext context)
    {
        if (!Enabled) { helper.Init(context); return Reject("G8_HELPER_NATIVE_DISABLED"); }
        var before = Read(init);
        helper.Init(context);
        var after = Read(init);
        var method = OwnedHelperDispatchBinding.Targets(helper.GetType()).Single(t => t.Role == "INIT").Method;
        return Complete(before, after, [("INIT", method)]);
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    internal static Task InvokeProcess(ITagHelper helper, TagHelperContext context, TagHelperOutput output,
        out NativeHelperInvocationSubject observation)
    {
        if (!Enabled) { observation = Reject("G8_HELPER_NATIVE_DISABLED"); return helper.ProcessAsync(context, output); }
        var before = Read(process);
        var task = helper.ProcessAsync(context, output);
        var after = Read(process);
        var targets = OwnedHelperDispatchBinding.Targets(helper.GetType());
        var asyncMethod = targets.Single(t => t.Role == "PROCESS_ASYNC").Method;
        observation = asyncMethod.DeclaringType != typeof(TagHelper) || !task.IsCompletedSuccessfully ?
            Reject("G8_HELPER_NATIVE_ASYNC_CONTINUATION_UNSUPPORTED") :
            Complete(before, after, [("PROCESS_ASYNC", asyncMethod), ("PROCESS", OwnedHelperDispatchBinding.SyncTarget(helper.GetType()))]);
        return task;
    }
}
