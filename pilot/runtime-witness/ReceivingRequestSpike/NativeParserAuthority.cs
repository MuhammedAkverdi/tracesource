using System.Reflection;
using System.Reflection.Emit;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

namespace Trace.ReceivingRequestSpike;

// Fixture-only, pinned Windows x64/CLR9 native prefix. No application-supplied
// frames, booleans or diagnostic payloads enter this authority.
internal sealed class NativeParserAuthority : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    struct Frame { internal Guid Mvid; internal uint Token, IlOffset, Flags, Reserved; }
    [StructLayout(LayoutKind.Sequential)]
    struct Range { internal Frame Frame; internal uint IlEnd,Reserved; }
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)]
    static extern unsafe uint SpikeCallsite(Frame* frames,uint capacity,uint requested,uint* count);
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)]
    static extern unsafe uint SpikeCallsiteRanges(Range* frames,uint capacity,uint requested,uint* count);
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern uint SpikeState();
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern uint SpikeFault();
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern uint SpikeCallsiteFault();
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern uint SpikeCallsiteCodeCount();
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern ulong SpikeCurrentRequestOwner();
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern uint SpikeTargetSubject(uint target,out Frame subject);
    [StructLayout(LayoutKind.Sequential)]
    internal struct Invocation {internal ulong Sequence,Id,Parent;internal uint Target,Thread,Phase,Outcome;}
    [StructLayout(LayoutKind.Sequential)]
    internal struct Owner {internal Invocation Event;internal ulong Root;internal uint Relation,Lifetime;}
    [StructLayout(LayoutKind.Sequential)]
    internal struct AsyncRecord {internal Invocation Event;internal ulong Root,Box;internal uint Relation,Epoch;}
    [StructLayout(LayoutKind.Sequential)]
    internal struct CompletionWindow {internal ulong Invocation,Root,Box,Sequence;internal uint Epoch,Thread;internal ulong UnwindInvocation;}
    [StructLayout(LayoutKind.Sequential)]
    struct Dispatch {internal ulong Invocation;internal uint Code,Count;internal Frame First,Second,Third,Fourth;}
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern unsafe uint SpikeOwnerRead(Owner* records,uint capacity);
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern unsafe uint SpikeAsyncRead(AsyncRecord* records,uint capacity);
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern unsafe uint SpikeAsyncDispatchRead(Dispatch* records,uint capacity);
    [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern uint SpikeAsyncState();
    [DllImport("TraceClrInvocationSpike", EntryPoint="SpikeAsyncCompletionWindowV2", CallingConvention=CallingConvention.Cdecl)] static extern unsafe uint SpikeAsyncCompletionWindow(CompletionWindow* records,uint capacity,ulong* watermark);
    readonly List<FileStream> pins=[];
    readonly Dictionary<string,HashSet<uint>> returns=[];
    readonly List<(uint Start,uint End,string? Operation)> calls=[];
    readonly Guid parserMvid;
    readonly uint parserToken;
    bool disposed;
    internal static readonly Type Protocol=Assembly.Load("Microsoft.AspNetCore.Server.Kestrel.Core")
        .GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.HttpProtocol",true)!;
    internal static readonly MethodInfo Parser=Protocol.GetNestedTypes(BindingFlags.NonPublic)
        .Single(t=>t.Name.StartsWith("<ProcessRequests>",StringComparison.Ordinal)).GetMethod("MoveNext",BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public)!;
    internal static readonly Type HostingApplication=Assembly.Load("Microsoft.AspNetCore.Hosting")
        .GetType("Microsoft.AspNetCore.Hosting.HostingApplication",true)!;
    internal static readonly Type HostingContext=HostingApplication.GetNestedType("Context",BindingFlags.Public|BindingFlags.NonPublic)!;
    internal static readonly MethodInfo ResponseCallbacks=Protocol.GetNestedTypes(BindingFlags.NonPublic)
        .Single(t=>t.Name.Contains("FireOnCompleted",StringComparison.Ordinal)).GetMethod("MoveNext",BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public)!;
    internal object? ResponseCallbackObservation;
    internal NativeParserAuthority(string native)
    {
        try {
            foreach(var path in new[]{native,Parser.Module.Assembly.Location,typeof(NativeParserAuthority).Assembly.Location,HostingApplication.Assembly.Location})
                pins.Add(new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read));
            var library=NativeLibrary.Load(native);
            NativeLibrary.SetDllImportResolver(typeof(NativeParserAuthority).Assembly,(name,_,_)=>name=="TraceClrInvocationSpike"?library:IntPtr.Zero);
            parserMvid=Parser.Module.ModuleVersionId;parserToken=(uint)Parser.MetadataToken;
            DecodeReturns();
        } catch { Dispose();throw; }
    }
    // Inspect the actual pinned loaded IL. Only the exact successor of the
    // application's interface operation is allowed; no nearest/source-line map.
    void DecodeReturns()
    {
        var opcodes=typeof(OpCodes).GetFields().Where(f=>f.FieldType==typeof(OpCode)).Select(f=>(OpCode)f.GetValue(null)!)
            .ToDictionary(o=>unchecked((ushort)o.Value));
        var bytes=Parser.GetMethodBody()!.GetILAsByteArray()!;
        for(int index=0;index<bytes.Length;) {
            ushort value=bytes[index++];if(value==0xfe)value=(ushort)(0xfe00|bytes[index++]);
            var op=opcodes[value];int operand=index;
            int size=op.OperandType switch { OperandType.InlineNone=>0,
                OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar=>1,
                OperandType.InlineVar=>2,OperandType.InlineI8 or OperandType.InlineR=>8,
                OperandType.InlineSwitch=>4+4*BitConverter.ToInt32(bytes,index),_=>4 };
            index+=size;
            if(op!=OpCodes.Callvirt&&op!=OpCodes.Call&&op!=OpCodes.Newobj)continue;
            var method=Parser.Module.ResolveMethod(BitConverter.ToInt32(bytes,operand),Parser.DeclaringType!.GetGenericArguments(),null)!;
            var declaring=method.DeclaringType;
            bool application=declaring?.IsGenericType==true&&declaring.GetGenericTypeDefinition()==typeof(Microsoft.AspNetCore.Hosting.Server.IHttpApplication<>);
            calls.Add(((uint)(operand-op.Size),(uint)index,application?method.Name:null));
            if(!application)continue;
            if(!returns.TryGetValue(method.Name,out var sites))returns[method.Name]=sites=[];
            sites.Add((uint)index);
        }
        foreach(var name in new[]{"CreateContext","ProcessRequestAsync","DisposeContext"})
            if(!returns.TryGetValue(name,out var sites)||sites.Count==0)throw new InvalidOperationException("PARSER_IL_PROFILE_UNSUPPORTED");
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    internal unsafe bool Capture(string operation)
    {
        if(disposed||SpikeState()!=1||SpikeFault()!=0)return false;
        var ranges=new Range[3];uint count=0,code;
        fixed(Range* pointer=ranges)code=SpikeCallsiteRanges(pointer,3,3,&count);
        var frames=ranges.Select(r=>r.Frame).ToArray();
        // Capture -> our IHttpApplication adapter -> immediate real parser.
        // An application trampoline inside middleware cannot search ancestors.
        if(code!=0||count!=3||frames[2].Mvid!=parserMvid||frames[2].Token!=parserToken||frames[2].Flags!=1||frames[2].Reserved!=0||ranges[2].Reserved!=0)return false;
        if(returns.TryGetValue(operation,out var sites)&&sites.Contains(frames[2].IlOffset))return true;
        // CLR may coalesce non-call IL instructions into one native region.
        // The actual live native return IP must select a finite region, whose
        // complete decoded IL contains exactly one call, of this operation.
        uint start=frames[2].IlOffset,end=ranges[2].IlEnd;
        if(end<=start)return false;
        var region=calls.Where(c=>c.Start>=start&&c.Start<end).ToArray();
        return region.Length==1&&region[0].End<=end&&region[0].Operation==operation;
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    internal unsafe bool CaptureResponseCompleted()
    {
        if(!Live())return false;
        var ranges=new Range[3];uint count=0,code;
        fixed(Range* pointer=ranges)code=SpikeCallsiteRanges(pointer,3,3,&count);
        var caller=ranges[2].Frame;
        ResponseCallbackObservation=new {code,count,caller.Mvid,caller.Token,caller.IlOffset,caller.Flags,IlEnd=ranges[2].IlEnd,
            expectedToken=ResponseCallbacks.MetadataToken};
        if(code!=0||count!=3||caller.Mvid!=ResponseCallbacks.Module.ModuleVersionId||
            caller.Token!=(uint)ResponseCallbacks.MetadataToken||caller.Flags!=1||caller.Reserved!=0||ranges[2].Reserved!=0)return false;
        var ops=typeof(OpCodes).GetFields().Where(f=>f.FieldType==typeof(OpCode)).Select(f=>(OpCode)f.GetValue(null)!)
            .ToDictionary(o=>unchecked((ushort)o.Value));
        var bytes=ResponseCallbacks.GetMethodBody()!.GetILAsByteArray()!;
        var sites=new List<(uint Start,uint End,bool Callback)>();
        for(int index=0;index<bytes.Length;) {
            int start=index;ushort value=bytes[index++];if(value==0xfe)value=(ushort)(0xfe00|bytes[index++]);
            var op=ops[value];int operand=index;
            index+=op.OperandType switch {OperandType.InlineNone=>0,
                OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar=>1,
                OperandType.InlineVar=>2,OperandType.InlineI8 or OperandType.InlineR=>8,
                OperandType.InlineSwitch=>4+4*BitConverter.ToInt32(bytes,index),_=>4};
            if(op!=OpCodes.Call&&op!=OpCodes.Callvirt&&op!=OpCodes.Newobj)continue;
            var method=ResponseCallbacks.Module.ResolveMethod(BitConverter.ToInt32(bytes,operand))!;
            sites.Add(((uint)start,(uint)index,method.Name=="Invoke"&&method.DeclaringType==typeof(Func<object,Task>)));
        }
        if(sites.Any(s=>s.Callback&&s.End==caller.IlOffset))return true;
        var region=sites.Where(s=>s.Start>=caller.IlOffset&&s.Start<ranges[2].IlEnd).ToArray();
        return region.Length==1&&region[0].Callback&&region[0].End<=ranges[2].IlEnd;
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    internal unsafe bool Live()
    {
        if(disposed||SpikeState()!=1||SpikeFault()!=0)return false;
        Frame frame=default;uint count=0;
        return SpikeCallsite(&frame,1,1,&count)==0&&count==1;
    }
    internal string[] PinHashes() => pins.Select(pin=> {pin.Position=0;return Convert.ToHexString(SHA256.HashData(pin)).ToLowerInvariant();}).ToArray();
    internal ulong CurrentOwner()=>Live()?SpikeCurrentRequestOwner():0;
    internal bool MatchesTarget(uint target,MethodInfo method)=>Live()&&SpikeTargetSubject(target,out var subject)==1&&subject.Flags==1&&
        subject.Reserved==0&&subject.Mvid==method.Module.ModuleVersionId&&subject.Token==(uint)method.MetadataToken;
    internal uint TargetFor(MethodInfo method) {
        var matches=Enumerable.Range(1,64).Select(i=>(uint)i).Where(i=>MatchesTarget(i,method)).ToArray();
        return matches.Length==1?matches[0]:0;
    }
    internal unsafe Owner[] OwnerRecords() {
        if(!Live())return [];
        var records=new Owner[8192];uint count;
        fixed(Owner* pointer=records)count=SpikeOwnerRead(pointer,8192);
        return records.Take((int)count).ToArray();
    }
    internal unsafe AsyncRecord[] AsyncRecords() {
        if(!Live()||SpikeAsyncState()!=1)return [];
        var records=new AsyncRecord[8192];uint count;
        fixed(AsyncRecord* pointer=records)count=SpikeAsyncRead(pointer,8192);
        return records.Take((int)count).ToArray();
    }
    internal unsafe (ulong Sequence,CompletionWindow[] Frames) CaptureCompletionWindow() {
        if(!Live()||SpikeAsyncState()!=1)return (0,[]);
        var records=new CompletionWindow[64];ulong watermark=0;uint count;
        try {fixed(CompletionWindow* pointer=records)count=SpikeAsyncCompletionWindow(pointer,64,&watermark);}
        catch(EntryPointNotFoundException) {return (0,[]);}
        return count<=64&&Live()?(watermark,records.Take((int)count).ToArray()):(0,[]);
    }
    internal unsafe bool RuntimeDispatch(ulong invocation,MethodInfo box) {
        if(!Live()||SpikeAsyncState()!=1)return false;
        var records=new Dispatch[1024];uint count;
        fixed(Dispatch* pointer=records)count=SpikeAsyncDispatchRead(pointer,1024);
        var matches=records.Take((int)count).Where(r=>r.Invocation==invocation).ToArray();
        if(matches.Length!=1||matches[0].Code!=0||matches[0].Count!=4)return false;
        var d=matches[0];
        bool Same(Frame f,MethodInfo m)=>f.Mvid==m.Module.ModuleVersionId&&f.Token==(uint)m.MetadataToken&&f.Reserved==0;
        if(!Same(d.First,box))return false;
        // Consecutive native callers, resolved only against the pinned CLR's
        // actual metadata. An app delegate/reflection/manual continuation is
        // not a Task dispatcher. Unknown CLR call paths remain unsupported.
        string? Name(Frame f) {
            if(f.Mvid!=typeof(Task).Module.ModuleVersionId||f.Reserved!=0||f.Token==0)return null;
            try {var m=typeof(Task).Module.ResolveMethod((int)f.Token);return m?.DeclaringType?.FullName+"::"+m?.Name;}catch{return null;}
        }
        const string Box="System.Runtime.CompilerServices.AsyncTaskMethodBuilder`1+AsyncStateMachineBox`1";
        var second=Name(d.Second);var third=Name(d.Third);var fourth=Name(d.Fourth);
        if(second==Box+"::MoveNext") {second=third;third=fourth;}
        return second==Box+"::ExecuteFromThreadPool"&&third=="System.Threading.ThreadPoolWorkQueue::DispatchWorkItem"||
            second=="System.Threading.Tasks.AwaitTaskContinuation::RunOrScheduleAction"&&third=="System.Threading.Tasks.Task::RunContinuations";
    }
    internal object Status()=>new {state=SpikeState(),fault=SpikeFault(),callsiteFault=SpikeCallsiteFault(),codeMaps=SpikeCallsiteCodeCount()};
    public void Dispose() { disposed=true;foreach(var pin in pins)pin.Dispose();pins.Clear(); }
}
