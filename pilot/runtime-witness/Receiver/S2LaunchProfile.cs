using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
using Trace.RuntimeWitness;

// Operator-pinned deployment plan. NOT a runtime/source certificate and NOT an
// S2 capability registration. Locks live until the receiver closes its epoch.
internal sealed class S2LaunchProfile
{
    internal string Hook = "", HookHash = "", Native = "", NativeHash = "", Targets = "";
    internal string Bootstrap = "", BootstrapHash = "", BootstrapMvid = "";
    internal string AsyncTargets = "", AsyncTaskTargets = "";
    internal bool OwnsBrowserBootstrap(string image) => Bootstrap != "" &&
        string.Equals(Path.GetFullPath(image), Bootstrap, StringComparison.OrdinalIgnoreCase) && Wire.Sha256(image) == BootstrapHash;
    internal readonly List<(string Mvid, int Token)> Methods = new List<(string, int)>();
    internal static S2LaunchProfile Load(string root, string path, string pin, List<FileStream> locks,
        Func<string, string?> tfm)
    {
        var profile = new S2LaunchProfile();
        string Safe(string name) {
            string full = Path.GetFullPath(Path.Combine(root, name));
            if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
            for (string? current = full; current != null; current = Path.GetDirectoryName(current)) {
                if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
                if (string.Equals(current, root, StringComparison.OrdinalIgnoreCase)) break;
            }
            return full;
        }
        string Lock(string name, string hash) {
            if (hash.Length != 64 || hash.Any(c => !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f'))) throw new InvalidDataException();
            string full = Safe(name);
            locks.Add(new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.Read));
            if (Wire.Sha256(full) != hash) throw new InvalidDataException();
            return full;
        }
        string manifest = Lock(path, pin);
        if (new FileInfo(manifest).Length > 16384) throw new InvalidDataException();
        using var doc = Wire.Parse(File.ReadAllBytes(manifest));
        var e = doc.RootElement;
        bool hasAsync=e.TryGetProperty("async",out var asyncPlan);
        if (e.TryGetProperty("browserBootstrap", out var bootstrap)) {
            Wire.Keys(e, hasAsync?new[]{"protocol", "runtime", "hook", "native", "targets", "browserBootstrap", "async"}:new[]{"protocol", "runtime", "hook", "native", "targets", "browserBootstrap"});
            Wire.Keys(bootstrap, "file", "sha256", "mvid");
            profile.BootstrapHash = Wire.Text(bootstrap, "sha256"); profile.Bootstrap = Lock(Wire.Text(bootstrap, "file"), profile.BootstrapHash);
            profile.BootstrapMvid = Wire.Text(bootstrap, "mvid");
            using var bytes = File.OpenRead(profile.Bootstrap); using var pe = new PEReader(bytes); var md = pe.GetMetadataReader();
            if (md.GetString(md.GetAssemblyDefinition().Name) != "TraceRuntimeWitnessS2Bootstrap" ||
                md.GetGuid(md.GetModuleDefinition().Mvid).ToString("D") != profile.BootstrapMvid) throw new InvalidDataException();
        } else Wire.Keys(e, hasAsync?new[]{"protocol", "runtime", "hook", "native", "targets", "async"}:new[]{"protocol", "runtime", "hook", "native", "targets"});
        if (e.GetProperty("protocol").GetInt32() != 1 || e.GetProperty("runtime").GetInt32() != 9) throw new InvalidDataException();
        var hook = e.GetProperty("hook"); Wire.Keys(hook, "file", "sha256", "mvid");
        profile.HookHash = Wire.Text(hook, "sha256"); profile.Hook = Lock(Wire.Text(hook, "file"), profile.HookHash);
        using (var image = File.OpenRead(profile.Hook)) {
            using var pe = new PEReader(image); var md = pe.GetMetadataReader();
            if (md.GetGuid(md.GetModuleDefinition().Mvid).ToString("D") != Wire.Text(hook, "mvid") ||
                tfm(profile.Hook) != ".NETCoreApp,Version=v9.0") throw new InvalidDataException();
        }
        var native = e.GetProperty("native"); Wire.Keys(native, "file", "sha256");
        profile.NativeHash = Wire.Text(native, "sha256"); profile.Native = Lock(Wire.Text(native, "file"), profile.NativeHash);
        using (var image = File.OpenRead(profile.Native)) {
            using var pe = new PEReader(image);
            if (pe.HasMetadata || pe.PEHeaders.CoffHeader.Machine != Machine.Amd64 ||
                (pe.PEHeaders.CoffHeader.Characteristics & Characteristics.Dll) == 0) throw new InvalidDataException();
        }
        foreach (var target in e.GetProperty("targets").EnumerateArray()) {
            Wire.Keys(target, "mvid", "token"); string mvid = Wire.Text(target, "mvid"); int token = target.GetProperty("token").GetInt32();
            if (!Guid.TryParseExact(mvid, "D", out var id) || id == Guid.Empty || id.ToString("D") != mvid ||
                (token & unchecked((int)0xff000000)) != 0x06000000 || (token & 0xffffff) == 0 ||
                profile.Methods.Contains((mvid, token)) || profile.Methods.Count == 64) throw new InvalidDataException();
            profile.Methods.Add((mvid, token));
        }
        if (profile.Methods.Count < 2) throw new InvalidDataException();
        if(hasAsync) {
            Wire.Keys(asyncPlan,"builder","dispatchers","completion","kickoffs");
            int builder=asyncPlan.GetProperty("builder").GetInt32(),completion=asyncPlan.GetProperty("completion").GetInt32();
            int[] dispatchers=asyncPlan.GetProperty("dispatchers").EnumerateArray().Select(v=>v.GetInt32()).ToArray();
            int[] kickoffs=asyncPlan.GetProperty("kickoffs").EnumerateArray().Select(v=>v.GetInt32()).ToArray();
            var indices=new[]{builder,completion}.Concat(dispatchers).Concat(kickoffs).ToArray();
            if(dispatchers.Length!=2||kickoffs.Length<1||indices.Any(i=>i<2||i>profile.Methods.Count)||indices.Distinct().Count()!=indices.Length)throw new InvalidDataException();
            bool Match(int index,MethodInfo method)=>profile.Methods[index-1]==(method.Module.ModuleVersionId.ToString("D"),method.MetadataToken);
            var build=typeof(AsyncTaskMethodBuilder<>).GetMethod("GetStateMachineBox",BindingFlags.Static|BindingFlags.NonPublic)!;
            var box=typeof(AsyncTaskMethodBuilder<>).GetNestedTypes(BindingFlags.Public|BindingFlags.NonPublic).Single(t=>t.Name.StartsWith("AsyncStateMachineBox`",StringComparison.Ordinal));
            var moves=box.GetMethods(BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.DeclaredOnly).Where(m=>m.Name=="MoveNext").OrderBy(m=>m.GetParameters().Length).ToArray();
            var finish=typeof(Task<>).GetMethod("TrySetResult",BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.DeclaredOnly)!;
            if(moves.Length!=2||!Match(builder,build)||!Match(dispatchers[0],moves[0])||!Match(dispatchers[1],moves[1])||!Match(completion,finish)||
                kickoffs.Any(i=>profile.Methods[i-1].Mvid==build.Module.ModuleVersionId.ToString("D")))throw new InvalidDataException();
            // Deployment selection only. Compiler/PDB, actual box/dispatch,
            // native request and successful completion still close per claim.
            profile.AsyncTargets=string.Join(",",new[]{builder}.Concat(dispatchers));
            profile.AsyncTaskTargets=string.Join(",",new[]{completion}.Concat(kickoffs));
        }
        profile.Targets = string.Join(",", profile.Methods.Select(m => m.Mvid + ":" + m.Token.ToString("x8")));
        return profile;
    }
    internal bool HasEntryTarget(string mvid, Dictionary<string, HashSet<int>> metadata) =>
        Methods.Skip(1).Any(m => m.Mvid == mvid && metadata.TryGetValue(mvid, out var tokens) && tokens.Contains(m.Token));
    internal void Apply(ProcessStartInfo start, string s1Hook)
    {
        // Ignore inherited experimental switches; this exact bounded launch is
        // selected by the separately pinned plan, never by an application header.
        foreach (string key in start.Environment.Keys.ToArray())
            if (key.StartsWith("TRACE_RW_S2_", StringComparison.Ordinal) || key.StartsWith("TRACE_RW_SPIKE_", StringComparison.Ordinal) ||
                key.StartsWith("CORECLR_PROFILER", StringComparison.Ordinal) || key.StartsWith("COR_PROFILER", StringComparison.Ordinal)) start.Environment.Remove(key);
        start.Environment["DOTNET_STARTUP_HOOKS"] = s1Hook + Path.PathSeparator + Hook;
        start.Environment["TRACE_RW_S2_ENABLE"] = "1";
        start.Environment["TRACE_RW_S2_HOOK_SHA256"] = HookHash;
        start.Environment["TRACE_RW_S2_NATIVE_PATH"] = Native; start.Environment["TRACE_RW_S2_NATIVE_SHA256"] = NativeHash;
        start.Environment["CORECLR_ENABLE_PROFILING"] = "1";
        start.Environment["CORECLR_PROFILER"] = "{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
        start.Environment["CORECLR_PROFILER_PATH_64"] = Native;
        start.Environment["TRACE_RW_SPIKE_TARGETS"] = Targets;
        foreach (string key in new[] { "TRACE_RW_SPIKE_CALLSITE", "TRACE_RW_SPIKE_CALLSITE_EXACT", "TRACE_RW_SPIKE_REQUEST_TARGET" }) start.Environment[key] = "1";
        if(AsyncTargets!="") {
            start.Environment["TRACE_RW_SPIKE_ASYNC_TARGETS"]=AsyncTargets;
            start.Environment["TRACE_RW_SPIKE_ASYNC_TASK_TARGETS"]=AsyncTaskTargets;
            start.Environment["TRACE_RW_SPIKE_ASYNC_CALLSITE"]="1";
            start.Environment["TRACE_RW_SPIKE_ASYNC_GC"]="full";
        }
        start.Environment["COMPlus_ReadyToRun"] = "0"; start.Environment["COMPlus_TieredCompilation"] = "0";
    }
}
