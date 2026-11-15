using System.Reflection;
using System.Reflection.Emit;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using Microsoft.AspNetCore.Mvc.Razor;

namespace Trace.RuntimeWitness.CompilerSpike;

// Internal opt-in fixture gate. The native live immediate caller is matched to
// decoded loaded generated IL. This does NOT certify HTTP ownership, pinned
// source/build closure, buffers, final bytes, or browser parser/node lineage.
internal static class NativeEmitterCallsite
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Frame { internal Guid Mvid; internal uint Token, IlOffset, Flags, Reserved; }
    private sealed record Manifest(Type Page, MethodInfo Body, Dictionary<uint,int> Callsites);
    private readonly record struct Instruction(int Offset, OpCode Code, int? Operand);
    private static readonly object sync = new();
    private static readonly Dictionary<Assembly,Manifest> manifests = new();
    private static readonly Dictionary<ushort,OpCode> opcodes = typeof(OpCodes).GetFields()
        .Where(f=>f.FieldType==typeof(OpCode)).Select(f=>(OpCode)f.GetValue(null)!).ToDictionary(o=>unchecked((ushort)o.Value));
    private static readonly MethodInfo enter = typeof(EmitterRuntime).GetMethod(nameof(EmitterRuntime.Enter))!;
    private static readonly MethodInfo matches = typeof(NativeEmitterCallsite).GetMethod(nameof(Matches),BindingFlags.Static|BindingFlags.NonPublic)!;
    private static IntPtr query;
    private static IntPtr library;
    internal static string LastRejection { get; private set; } = "NONE";
    internal static uint LastNativeOffset { get; private set; }
    internal static uint[] LastExpectedOffsets { get; private set; } = [];
    internal static string LastNativeOperation { get; private set; } = "NONE";
    private static bool Reject(string code) { LastRejection=code; return false; }
    internal static bool Enabled { get { lock(sync) return query != IntPtr.Zero; } }
    internal static void Enable(string path)
    {
        lock(sync) {
            if(query != IntPtr.Zero) throw new InvalidOperationException("NATIVE_EMITTER_ALREADY_ENABLED");
            library=NativeLibrary.Load(Path.GetFullPath(path));
            query=NativeLibrary.GetExport(library,"SpikeCallsite");
        }
    }
    internal static void Reset() { lock(sync) { manifests.Clear(); LastRejection="NONE"; LastNativeOffset=0; LastExpectedOffsets=[]; LastNativeOperation="NONE"; } }
    internal static bool Register(Assembly assembly, IReadOnlyList<EmitterSite> sites)
    {
        lock(sync) {
            if(query == IntPtr.Zero) return true;
            try {
                var pages=assembly.GetTypes().Where(t=>!t.IsAbstract && typeof(RazorPageBase).IsAssignableFrom(t)).ToArray();
                if(pages.Length!=1 || manifests.Count>=128 || manifests.ContainsKey(assembly)) return Reject("NATIVE_EMITTER_PAGE_MANIFEST_INVALID");
                var execute=pages[0].GetMethod("ExecuteAsync")!;
                var state=execute.GetCustomAttribute<AsyncStateMachineAttribute>()?.StateMachineType;
                var body=state?.GetMethod("MoveNext",BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public);
                if(body==null || body.Module.Assembly!=assembly) return Reject("NATIVE_EMITTER_STATE_MACHINE_INVALID");
                var instructions=Decode(body); var continuations=new Dictionary<uint,int>(); var seen=new HashSet<int>();
                for(int i=0;i<instructions.Length;i++) {
                    var instruction=instructions[i];
                    if(instruction.Code!=OpCodes.Call || instruction.Operand==null || body.Module.ResolveMethod(instruction.Operand.Value)!=enter) continue;
                    // A supported generated wrapper passes one constant site and
                    // the compiler's cached page local, immediately before call.
                    int? local=i<2?null:Local(instructions[i-1]);
                    var locals=body.GetMethodBody()!.LocalVariables;
                    if(local is not int localIndex || localIndex<0 || localIndex>=locals.Count || locals[localIndex].LocalType!=pages[0])
                        return Reject("NATIVE_EMITTER_PAGE_ARGUMENT_IL_UNSUPPORTED");
                    int? site=Constant(instructions[i-2]);
                    if(site is not int id || id<1 || id>sites.Count || !seen.Add(id)) return Reject("NATIVE_EMITTER_SITE_IL_INVALID");
                    // CLR maps can label a call's native return IP with the
                    // exact IL expression start rather than its successor.
                    // Admit ONLY the two decoded argument loads, this call, and
                    // its immediate successor. There are no intervening calls,
                    // branches, arbitrary intervals, or nearest-offset search.
                    foreach(uint offset in new[]{checked((uint)instructions[i-2].Offset),checked((uint)instructions[i-1].Offset),
                        checked((uint)instruction.Offset),checked((uint)(instruction.Offset+5))})
                        if(!continuations.TryAdd(offset,id)) return Reject("NATIVE_EMITTER_CALLSITE_AMBIGUOUS");
                    // An await-spanning using scope is stored in the generated
                    // state machine. Its exact assignment begins by loading
                    // that receiver before the two call arguments. Admit this
                    // one extra instruction ONLY for the immediate, typed
                    // IEmitterScope field store belonging to this MoveNext.
                    if(i>=3 && instructions[i-3].Code==OpCodes.Ldarg_0 && i+1<instructions.Length &&
                        instructions[i+1].Code==OpCodes.Stfld && instructions[i+1].Operand is int fieldToken &&
                        body.Module.ResolveField(fieldToken) is FieldInfo field && field.DeclaringType==body.DeclaringType && field.FieldType==typeof(IEmitterScope))
                        if(!continuations.TryAdd(checked((uint)instructions[i-3].Offset),id)) return Reject("NATIVE_EMITTER_CALLSITE_AMBIGUOUS");
                }
                if(seen.Count!=sites.Count || sites.Where((s,i)=>s.Id!=i+1).Any()) return Reject("NATIVE_EMITTER_SITE_COVERAGE_MISSING");
                manifests.Add(assembly,new(pages[0],body,continuations)); return true;
            } catch { return Reject("NATIVE_EMITTER_MANIFEST_EXCEPTION"); }
        }
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    internal static unsafe bool Matches(RazorPageBase page, int site)
    {
        lock(sync) {
            if(query==IntPtr.Zero || !manifests.TryGetValue(page.GetType().Assembly,out var manifest) || page.GetType()!=manifest.Page)
                return Reject("NATIVE_EMITTER_UNREGISTERED_PAGE");
            // Pinned, fixed identity-only frame layout. No native address or
            // stack data is exported; no ancestor scan/nearest IL fallback.
            IntPtr storage=Marshal.AllocHGlobal(3*32);
            try {
                for(int i=0;i<3*32;i++) Marshal.WriteByte(storage,i,0);
                uint count=0;
                var nativeQuery=(delegate* unmanaged[Cdecl]<IntPtr,uint,uint,uint*,uint>)query;
                if(nativeQuery(storage,3,3,&count)!=0 || count!=3) return Reject("NATIVE_EMITTER_STACK_UNAVAILABLE");
                var first=Marshal.PtrToStructure<Frame>(storage);
                var second=Marshal.PtrToStructure<Frame>(IntPtr.Add(storage,32));
                var caller=Marshal.PtrToStructure<Frame>(IntPtr.Add(storage,64));
                if(first.Reserved!=0 || second.Reserved!=0 || caller.Reserved!=0) return Reject("NATIVE_EMITTER_FRAME_ABI_INVALID");
                if(first.Mvid!=matches.Module.ModuleVersionId || first.Token!=matches.MetadataToken) return Reject("NATIVE_EMITTER_READER_FRAME_MISMATCH");
                if(second.Mvid!=enter.Module.ModuleVersionId || second.Token!=enter.MetadataToken) return Reject("NATIVE_EMITTER_ENTRY_FRAME_MISMATCH");
                if(caller.Mvid!=manifest.Body.Module.ModuleVersionId || caller.Token!=manifest.Body.MetadataToken) return Reject("NATIVE_EMITTER_BODY_FRAME_MISMATCH");
                if(caller.Flags!=1) return Reject("NATIVE_EMITTER_CALLER_MAP_UNSUPPORTED");
                if(!manifest.Callsites.TryGetValue(caller.IlOffset,out int expected) || expected!=site) {
                    LastNativeOffset=caller.IlOffset; LastExpectedOffsets=manifest.Callsites.Where(p=>p.Value==site).Select(p=>p.Key).ToArray();
                    LastNativeOperation=Decode(manifest.Body).FirstOrDefault(i=>i.Offset==caller.IlOffset).Code.Name ?? "UNKNOWN";
                    return Reject("NATIVE_EMITTER_EXACT_CALLSITE_MISMATCH");
                }
                return true;
            } catch { return Reject("NATIVE_EMITTER_QUERY_EXCEPTION"); }
            finally { for(int i=0;i<3*32;i++) Marshal.WriteByte(storage,i,0); Marshal.FreeHGlobal(storage); }
        }
    }
    private static int? Constant(Instruction instruction)
    {
        if(instruction.Code==OpCodes.Ldc_I4 || instruction.Code==OpCodes.Ldc_I4_S) return instruction.Operand;
        if(instruction.Code==OpCodes.Ldc_I4_M1) return -1;
        for(int i=0;i<=8;i++) if(instruction.Code.Value==OpCodes.Ldc_I4_0.Value+i) return i;
        return null;
    }
    private static int? Local(Instruction instruction)
    {
        if(instruction.Code==OpCodes.Ldloc || instruction.Code==OpCodes.Ldloc_S) return instruction.Operand;
        for(int i=0;i<=3;i++) if(instruction.Code.Value==OpCodes.Ldloc_0.Value+i) return i;
        return null;
    }
    private static Instruction[] Decode(MethodInfo method)
    {
        byte[] bytes=method.GetMethodBody()!.GetILAsByteArray()!; var instructions=new List<Instruction>();
        for(int index=0;index<bytes.Length;) {
            int offset=index; ushort value=bytes[index++]; if(value==0xfe) value=(ushort)(0xfe00|bytes[index++]);
            var opcode=opcodes[value];
            int size=opcode.OperandType switch {
                OperandType.InlineNone=>0, OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar=>1,
                OperandType.InlineVar=>2, OperandType.InlineI8 or OperandType.InlineR=>8,
                OperandType.InlineSwitch=>checked(4+4*BitConverter.ToInt32(bytes,index)), _=>4
            };
            if(size<0 || size>bytes.Length-index) throw new InvalidOperationException("NATIVE_EMITTER_IL_INVALID");
            int? operand=size==4?BitConverter.ToInt32(bytes,index):size==2?BitConverter.ToUInt16(bytes,index):size==1?(opcode==OpCodes.Ldc_I4_S?(int)(sbyte)bytes[index]:bytes[index]):null;
            instructions.Add(new(offset,opcode,operand)); index+=size;
        }
        return instructions.ToArray();
    }
}
