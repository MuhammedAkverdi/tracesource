using System.Diagnostics;
using System.Reflection;
using System.Reflection.Emit;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;

internal static class Program
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Frame { internal Guid Mvid; internal uint Token, IlOffset, Flags, Reserved; }
    [DllImport("TraceClrInvocationSpike", CallingConvention = CallingConvention.Cdecl)]
    private static extern unsafe uint SpikeCallsite(Frame* frames, uint capacity, uint requested, uint* count);
    [DllImport("TraceClrInvocationSpike", CallingConvention = CallingConvention.Cdecl)] private static extern uint SpikeState();
    [DllImport("TraceClrInvocationSpike", CallingConvention = CallingConvention.Cdecl)] private static extern uint SpikeFault();
    internal static uint ReadNativeFault() => SpikeFault();
    [DllImport("kernel32.dll")] private static extern void SetLastError(uint error);
    [DllImport("kernel32.dll")] private static extern uint GetLastError();
    private static int passed, failed;
    private static readonly List<string> failures = [];
    private sealed class GeneratedPins : IDisposable
    {
        private readonly List<FileStream> locks = [];
        internal readonly List<object> Artifacts = [];
        internal GeneratedPins(string directory)
        {
            try {
                for(int i=0;i<2;i++) {
                    string name="generated-page-"+i+".dll";
                    var pin=new FileStream(Path.Combine(directory,name),FileMode.Open,FileAccess.Read,FileShare.Read);
                    locks.Add(pin); Artifacts.Add(new{name,sha256=Convert.ToHexString(SHA256.HashData(pin)).ToLowerInvariant()});
                }
            } catch { Dispose(); throw; }
        }
        public void Dispose() { foreach(var pin in locks) pin.Dispose(); }
    }
    private static void Check(bool value, string code) { if(value) passed++; else { failed++; failures.Add(code); } }
    private static readonly MethodInfo TargetMethod = typeof(Program).GetMethod(nameof(Target), BindingFlags.Static | BindingFlags.NonPublic)!;
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static unsafe (uint Code, Frame[] Frames) Probe(uint capacity = 64, uint requested = 2)
    {
        var frames = new Frame[64]; uint count = 0, code;
        fixed(Frame* destination = frames) code = SpikeCallsite(destination, capacity, requested, &count);
        return (code, frames.Take(checked((int)count)).ToArray());
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    private static (uint Code, Frame[] Frames) Target() => Probe();
    [MethodImpl(MethodImplOptions.NoInlining)] private static (uint Code, Frame[] Frames) Trampoline() => Probe();
    [MethodImpl(MethodImplOptions.NoInlining)] private static (uint Code, Frame[] Frames) IndirectTarget() => Trampoline();
    // Reflection.Emit opcode tables decode the actual loaded IL. These tests do
    // not use PDB/nearest lines or names as a native callsite oracle.
    private static int[] CallOffsets(MethodInfo owner, MethodInfo callee)
    {
        var opcodes = typeof(OpCodes).GetFields().Where(f => f.FieldType == typeof(OpCode))
            .Select(f => (OpCode)f.GetValue(null)!).ToDictionary(o => unchecked((ushort)o.Value));
        byte[] bytes = owner.GetMethodBody()!.GetILAsByteArray()!; var offsets = new List<int>();
        for(int index = 0; index < bytes.Length;) {
            int offset = index; ushort value = bytes[index++]; if(value == 0xfe) value = (ushort)(0xfe00 | bytes[index++]);
            var opcode = opcodes[value];
            int size = opcode.OperandType switch {
                OperandType.InlineNone => 0, OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar => 1,
                OperandType.InlineVar => 2, OperandType.InlineI8 or OperandType.InlineR => 8,
                OperandType.InlineSwitch => 4 + 4 * BitConverter.ToInt32(bytes, index), _ => 4
            };
            if(opcode == OpCodes.Call && owner.Module.ResolveMethod(BitConverter.ToInt32(bytes, index)) == callee) offsets.Add(offset);
            index += size;
        }
        return offsets.ToArray();
    }
    private static int Fixture(string native, string mode)
    {
        IntPtr library = NativeLibrary.Load(native);
        NativeLibrary.SetDllImportResolver(typeof(Program).Assembly, (name, _, _) => name == "TraceClrInvocationSpike" ? library : IntPtr.Zero);
        var snapshot = Target();
        if(mode == "enabled") {
            Check(snapshot.Code == 0 && snapshot.Frames.Length > 1, "NATIVE_CURRENT_STACK_COMPLETE");
            Check(Marshal.SizeOf<Frame>() == 32 && snapshot.Frames.All(f => f.Reserved == 0 && f.Flags is 0 or 1), "IDENTITY_ONLY_ABI");
            var target = snapshot.Frames.Where(f => f.Mvid == TargetMethod.Module.ModuleVersionId && f.Token == TargetMethod.MetadataToken).ToArray();
            Check(target.Length == 1, "ACTUAL_CALLER_MVID_TOKEN");
            var probe = typeof(Program).GetMethod(nameof(Probe), BindingFlags.Static | BindingFlags.NonPublic)!;
            Check(snapshot.Frames.Length > 1 && snapshot.Frames[0].Token == probe.MetadataToken && snapshot.Frames[1].Token == TargetMethod.MetadataToken,
                "IMMEDIATE_MANAGED_CALLER_NO_ANCESTOR_SEARCH");
            int[] calls = CallOffsets(TargetMethod, probe);
            Check(calls.Length == 1, "INDEPENDENT_LOADED_IL_CALL_ORACLE");
            // A paused caller's live IP is its exact return continuation, not
            // the call instruction. A call operand is four bytes: decode the
            // actual IL instruction, then require its exact successor offset.
            Check(target.Length == 1 && target[0].Flags == 1 && calls.Any(offset => offset + 5 == target[0].IlOffset), "EXACT_NATIVE_IP_TO_RETURN_CONTINUATION_IL");
            SetLastError(5); _ = Target(); Check(GetLastError() == 5, "NATIVE_STACK_QUERY_PRESERVES_LAST_ERROR");
            var tooSmall = Probe(1); Check(tooSmall.Code == 4 && tooSmall.Frames.Length == 0, "CAPACITY_NO_PARTIAL_STACK");
            var invalid = Probe(0); Check(invalid.Code == 1 && invalid.Frames.Length == 0, "INVALID_CAPACITY_NO_STACK");
            Check(Probe(65).Code==1 && Probe(64,0).Code==1 && Probe(64,65).Code==1,"INVALID_PREFIX_BOUNDS_NO_STACK");
            var single=Probe(64,1); Check(single.Code==0 && single.Frames.Length==1 && single.Frames[0].Token==probe.MetadataToken,"EXACT_SINGLE_FRAME_PREFIX");
            var indirect=IndirectTarget();
            Check(indirect.Code==0 && indirect.Frames.Length==2 && indirect.Frames[1].Token==typeof(Program).GetMethod(nameof(Trampoline),BindingFlags.Static|BindingFlags.NonPublic)!.MetadataToken,
                "TRAMPOLINE_CANNOT_SUBSTITUTE_EXPECTED_ANCESTOR");
            Check(SpikeState() == 1 && SpikeFault() == 0, "PROBE_FAILURE_PRESERVES_INVOCATION_CHANNEL");
        } else {
            Check(snapshot.Code == 2 && snapshot.Frames.Length == 0, "DISABLED_OR_DORMANT_NO_STACK");
            Check(SpikeFault() == 0, "NO_FAULT_ON_DISABLED_PROBE");
        }
        Console.WriteLine(JsonSerializer.Serialize(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,
            nativeState=SpikeState(),nativeFault=SpikeFault(),snapshotCode=snapshot.Code,frameCount=snapshot.Frames.Length,
            callerMapFlags=snapshot.Frames.Length==2?snapshot.Frames[1].Flags:0,callerIlOffset=snapshot.Frames.Length==2?snapshot.Frames[1].IlOffset:0,
            callIlOffsets=CallOffsets(TargetMethod,typeof(Program).GetMethod(nameof(Probe), BindingFlags.Static | BindingFlags.NonPublic)!),confirmedClaims=0,wrongConfirmed=0}));
        return failed == 0 ? 0 : 1;
    }
    private static async Task<int> Main(string[] args)
    {
        try {
            if (args.Length == 3 && args[0] == "--g8-native-helper")
                return await HelperInvocationTests.Run(args[1], args[2]);
            if (args.Length == 4 && args[0] == "--g8-native-helper-child")
                return await HelperInvocationTests.Child(args[1], args[2], args[3]);
            if(args.Length == 4 && args[0] == "--fixture") {
                if(args[2].StartsWith("razor",StringComparison.Ordinal)) {
                    await RazorCallsiteTests.Run(args[1],args[3],args[2],Check);
                    Console.WriteLine(JsonSerializer.Serialize(new{state=failed==0?"PASS":"FAIL",passed,failed,failures,
                        confirmedClaims=0,wrongConfirmed=0})); return failed==0?0:1;
                }
                return Fixture(args[1], args[2]);
            }
            if(args.Length != 2) return 3;
            string native = Path.GetFullPath(args[0]), self = typeof(Program).Assembly.Location;
            using var nativeLock = new FileStream(native, FileMode.Open, FileAccess.Read, FileShare.Read);
            using var selfLock = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.Read);
            string nativeHash = Convert.ToHexString(SHA256.HashData(nativeLock)).ToLowerInvariant();
            string fixtureHash = Convert.ToHexString(SHA256.HashData(selfLock)).ToLowerInvariant();
            string artifactDirectory=Path.GetFullPath(args[1]);
            string generatedTargets=RazorCallsiteTests.Prepare(artifactDirectory);
            using var generatedPins=new GeneratedPins(artifactDirectory);
            var rows = new List<object>();
            foreach(string mode in new[]{"enabled","disabled","dormant","razor","razor-wrong-module","razor-dormant","razor-unload","razor-fresh","enabled"}) {
                var start = new ProcessStartInfo(Environment.GetEnvironmentVariable("TRACE_RW_DOTNET_EXE") ?? Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet") {
                    UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true, RedirectStandardError=true };
                foreach(string arg in new[]{self,"--fixture",native,mode,artifactDirectory}) start.ArgumentList.Add(arg);
                foreach(string key in new[]{"DOTNET_STARTUP_HOOKS","CORECLR_ENABLE_PROFILING","CORECLR_PROFILER","CORECLR_PROFILER_PATH","CORECLR_PROFILER_PATH_64","COR_ENABLE_PROFILING","TRACE_RW_SPIKE_CALLSITE"}) start.Environment.Remove(key);
                if(mode is not "dormant" and not "razor-dormant") {
                    start.Environment["CORECLR_ENABLE_PROFILING"]="1";
                    start.Environment["CORECLR_PROFILER"]="{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
                    start.Environment["CORECLR_PROFILER_PATH_64"]=native;
                }
                if(mode=="enabled" || mode.StartsWith("razor",StringComparison.Ordinal)) start.Environment["TRACE_RW_SPIKE_CALLSITE"]="1";
                string ownTarget=TargetMethod.Module.ModuleVersionId.ToString("D")+":"+TargetMethod.MetadataToken.ToString("x8");
                start.Environment["TRACE_RW_SPIKE_TARGETS"]=ownTarget+(mode=="razor-wrong-module"?"":","+generatedTargets);
                start.Environment["COMPlus_ReadyToRun"]="0"; start.Environment["COMPlus_TieredCompilation"]="0";
                using var child = Process.Start(start)!;
                var output = child.StandardOutput.ReadToEndAsync(); var errors = child.StandardError.ReadToEndAsync();
                using var timeout = new CancellationTokenSource(45000);
                try { await child.WaitForExitAsync(timeout.Token); }
                catch { if(!child.HasExited) child.Kill(true); await child.WaitForExitAsync(); await Task.WhenAll(output,errors); throw; }
                using var document = JsonDocument.Parse(await output); await errors;
                var root = document.RootElement;
                Check(child.ExitCode==0 && root.GetProperty("state").GetString()=="PASS", "PROFILE_"+mode);
                passed += root.GetProperty("passed").GetInt32(); failed += root.GetProperty("failed").GetInt32();
                foreach(var code in root.GetProperty("failures").EnumerateArray()) failures.Add(mode+"_"+code.GetString());
                if(mode.StartsWith("razor",StringComparison.Ordinal)) rows.Add(new{mode,exit=child.ExitCode,
                    passed=root.GetProperty("passed").GetInt32(),failed=root.GetProperty("failed").GetInt32()});
                else rows.Add(new{mode,exit=child.ExitCode,passed=root.GetProperty("passed").GetInt32(),failed=root.GetProperty("failed").GetInt32(),
                    snapshotCode=root.GetProperty("snapshotCode").GetUInt32(),frameCount=root.GetProperty("frameCount").GetInt32(),nativeState=root.GetProperty("nativeState").GetUInt32(),
                    callerMapFlags=root.GetProperty("callerMapFlags").GetUInt32(),callerIlOffset=root.GetProperty("callerIlOffset").GetUInt32(),callIlOffsets=root.GetProperty("callIlOffsets").EnumerateArray().Select(v=>v.GetInt32()).ToArray()});
            }
            Console.WriteLine(JsonSerializer.Serialize(new{state=failed==0?"PASS":"FAIL",passed,failed,failures,profiles=rows,
                nativeSha256=nativeHash,fixtureSha256=fixtureHash,generatedArtifacts=generatedPins.Artifacts,
                productCapability="DISABLED",callsiteAuthority="UNVERIFIED",sourceClosure="UNVERIFIED",requestOwnership="NOT_PROVEN",
                outputLineage="UNVERIFIED",parserLineage="UNVERIFIED",confirmedClaims=0,wrongConfirmed=0}));
            return failed==0?0:1;
        } catch(Exception exception) {
            failures.Add(exception.GetType().Name);
            Console.WriteLine(JsonSerializer.Serialize(new{state="FAIL",code="NATIVE_CALLSITE_FIXTURE_FAILED",passed,failed,failures,confirmedClaims=0,wrongConfirmed=0})); return 1;
        }
    }
}
