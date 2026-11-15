using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Text;
using System.Text.Json;
using System.Threading;
using Trace.RuntimeWitness;

internal static class Program
{
    static readonly object Output = new object();
    static readonly Dictionary<string, Child> Children = new Dictionary<string, Child>();
    static readonly List<FileStream> Locks = new List<FileStream>();
    static readonly byte[] Token = Wire.Random32();
    static readonly string Session = Guid.NewGuid().ToString("D");
    static string Hook = "", HookHash = "", HookMvid = "", SelfHash = "", Self = "";
    static volatile bool Closing;
    static S2LaunchProfile? S2;
    sealed class Child
    {
        internal Process Process = null!; internal long Ticks; internal int Clr; internal string Role = "", Instance = "", EntryMvid = "", PipeName = "";
        internal NamedPipeServerStream Pipe = null!; internal long Sequence; internal bool Admitted;
        internal readonly Dictionary<string, HashSet<int>> Metadata = new Dictionary<string, HashSet<int>>();
        internal readonly HashSet<string> Announced = new HashSet<string>();
        internal readonly Dictionary<string, FileStream> ModuleLocks = new Dictionary<string, FileStream>();
        internal readonly Queue<byte[]> Queue = new Queue<byte[]>();
        internal readonly object Sync = new object(); internal readonly AutoResetEvent Signal = new AutoResetEvent(false);
        internal bool Stopped;
        internal bool BrowserBootstrap;
        internal S2ParentLaunch? ParentLaunch;
    }
    static void Emit(object value) { lock (Output) Console.WriteLine(JsonSerializer.Serialize(value)); }
    static int Main(string[] args)
    {
        try {
            if (args.Length == 2 && args[0] == "--s2-target-plan") {
                Console.WriteLine(JsonSerializer.Serialize(S2TargetPlan.Describe(Path.GetFullPath(args[1])))); return 0;
            }
            if (args.Length == 2 && args[0] == "--describe") {
                Describe(Path.GetFullPath(args[1])); return 0;
            }
            if (args.Length == 3 && args[0] == "--build-manifest") {
                string root = Path.GetFullPath(args[1]), hook = Path.GetFullPath(args[2]);
                string receiver = Assembly.GetExecutingAssembly().Location;
                if (TargetFramework(hook) != ".NETCoreApp,Version=v5.0") { Code("TFM_INCOMPATIBLE"); return 4; }
                File.WriteAllBytes(Path.Combine(root, "integrity.json"), Wire.Json(new { protocol = 1, hookTfm = "net5.0",
                    hook = new { file = Path.GetRelativePath(root, hook).Replace('\\', '/'), sha256 = Wire.Sha256(hook), mvid = Mvid(hook) },
                    receiver = new { file = Path.GetRelativePath(root, receiver).Replace('\\', '/'), sha256 = Wire.Sha256(receiver), mvid = Mvid(receiver) },
                    runtimeAcceptance = Array.Empty<int>() }));
                return 0;
            }
            if (args.Length > 0 && args[0] == "--launch") return Client(args);
            bool s2 = args.Length == 7 && args[0] == "--serve-s2";
            if (!s2 && (args.Length != 5 || args[0] != "--serve")) return 2;
            if (!OperatingSystem.IsWindows()) return 3;
            Self = Assembly.GetExecutingAssembly().Location; SelfHash = Wire.Sha256(Self);
            string manifest = Path.GetFullPath(args[1]), pin = args[2];
            if (!string.Equals(Wire.Sha256(manifest), pin, StringComparison.Ordinal)) { Code("PACKAGE_PIN"); return 4; }
            using (var doc = JsonDocument.Parse(File.ReadAllBytes(manifest))) {
                var e = doc.RootElement; string root = Path.GetDirectoryName(manifest)!;
                Wire.Keys(e, "protocol", "hookTfm", "hook", "receiver", "runtimeAcceptance");
                if (e.GetProperty("protocol").GetInt32() != 1 || Wire.Text(e, "hookTfm") != "net5.0") { Code("TFM_INCOMPATIBLE"); return 4; }
                Hook = Pinned(root, e.GetProperty("hook"));
                if (!string.Equals(Pinned(root, e.GetProperty("receiver")), Self, StringComparison.OrdinalIgnoreCase)) { Code("PACKAGE_PIN"); return 4; }
                HookHash = Wire.Sha256(Hook); HookMvid = Mvid(Hook);
                if (TargetFramework(Hook) != ".NETCoreApp,Version=v5.0") { Code("TFM_INCOMPATIBLE"); return 4; }
                if (Mvid(Hook) != Wire.Text(e.GetProperty("hook"), "mvid")) { Code("HOOK_INTEGRITY"); return 4; }
                // Each CLR acceptance is a separately measured offline certificate, not SDK/roll-forward presence.
                AcceptedRuntimes = e.GetProperty("runtimeAcceptance").EnumerateArray().Select(x => x.GetInt32()).ToHashSet();
                if (s2) {
                    try {
                        S2 = S2LaunchProfile.Load(root, args[5], args[6], Locks, TargetFramework);
                        if (string.Equals(S2.Hook, Hook, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
                    } catch { Code("S2_PACKAGE_PIN"); return 4; }
                }
            }
            int parent = int.Parse(args[3]); long parentTicks = long.Parse(args[4]);
            // Node owns our inherited anonymous stdin/stdout handles. No HTTP/browser ingest.
            if (WindowsPeer.Parent(Environment.ProcessId) != parent || WindowsPeer.Ticks(parent) != parentTicks) { Code("BRIDGE_IDENTITY"); return 4; }
            string control = "trace-rw-control-" + Guid.NewGuid().ToString("N");
            var thread = new Thread(() => Control(control)) { IsBackground = true }; thread.Start();
            Emit(new { kind = "READY", protocol = 1, sessionId = Session, receiverPid = Environment.ProcessId,
                receiverTicks = WindowsPeer.Ticks(Environment.ProcessId).ToString(), controlPipe = control });
            // EOF from the pinning Node parent revokes every process epoch.
            string? shutdown = Console.ReadLine(); Closing = true;
            lock (Children) foreach (var c in Children.Values) Stop(c, "CHANNEL_LOST");
            if (shutdown == "STOP_CHILDREN") lock (Children) foreach (var c in Children.Values) {
                try { if (!c.Process.HasExited) c.Process.Kill(true); } catch { }
            }
            return 0;
        } catch { Code("COLLECTOR_ERROR"); return 1; }
        finally { Array.Clear(Token, 0, Token.Length); foreach (var file in Locks) file.Dispose(); }
    }
    static HashSet<int> AcceptedRuntimes = new HashSet<int>();
    static void Code(string suffix) => Emit(new { kind = "STATUS", state = "TRACE_STOPPED", code = "TRACE_STOPPED_RW_S1_" + suffix, confirmedClaims = 0 });
    static string Pinned(string root, JsonElement e)
    {
        Wire.Keys(e, "file", "sha256", "mvid");
        string name = Wire.Text(e, "file");
        string path = Path.GetFullPath(Path.Combine(root, name));
        if (!path.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
            (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
        var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); Locks.Add(file);
        if (Wire.Sha256(path) != Wire.Text(e, "sha256") || Mvid(path) != Wire.Text(e, "mvid")) throw new InvalidDataException();
        return path;
    }
    static string Mvid(string path)
    { using var stream = File.OpenRead(path); using var pe = new PEReader(stream); var r = pe.GetMetadataReader(); return r.GetGuid(r.GetModuleDefinition().Mvid).ToString("D"); }
    // Offline metadata lookup; never called on an event payload and never executes an app assembly.
    static void Describe(string path)
    {
        using var stream = File.OpenRead(path); using var pe = new PEReader(stream); var md = pe.GetMetadataReader();
        var types = new Dictionary<string, int>(); var methods = new List<object>(); var pages = new List<object>();
        foreach (var handle in md.TypeDefinitions) {
            var type = md.GetTypeDefinition(handle); string name = md.GetString(type.Name), ns = md.GetString(type.Namespace);
            string full = ns.Length == 0 ? name : ns + "." + name;
            types[full] = System.Reflection.Metadata.Ecma335.MetadataTokens.GetToken(handle);
            foreach (var methodHandle in type.GetMethods()) {
                var method = md.GetMethodDefinition(methodHandle);
                methods.Add(new { type = full, name = md.GetString(method.Name), metadataToken = System.Reflection.Metadata.Ecma335.MetadataTokens.GetToken(methodHandle) });
            }
        }
        foreach (var handle in md.GetAssemblyDefinition().GetCustomAttributes()) {
            var attr = md.GetCustomAttribute(handle); if (attr.Constructor.Kind != HandleKind.MemberReference) continue;
            var parent = md.GetMemberReference((MemberReferenceHandle)attr.Constructor).Parent;
            if (parent.Kind != HandleKind.TypeReference) continue;
            var type = md.GetTypeReference((TypeReferenceHandle)parent);
            if (md.GetString(type.Name) != "RazorCompiledItemAttribute" || md.GetString(type.Namespace) != "Microsoft.AspNetCore.Razor.Hosting") continue;
            var blob = md.GetBlobReader(attr.Value); if (blob.ReadUInt16() != 1) continue;
            string? typeName = blob.ReadSerializedString()?.Split(',')[0]; string? kind = blob.ReadSerializedString(), identity = blob.ReadSerializedString();
            if (typeName != null && kind == "mvc.1.0.view" && identity != null && types.TryGetValue(typeName, out var pageToken))
                pages.Add(new { identity, metadataToken = pageToken });
        }
        Console.WriteLine(JsonSerializer.Serialize(new { mvid = md.GetGuid(md.GetModuleDefinition().Mvid).ToString("D"),
            tfm = TargetFramework(path), methods, pages }));
    }
    static string? TargetFramework(string path)
    {
        using var stream = File.OpenRead(path); using var pe = new PEReader(stream); var reader = pe.GetMetadataReader();
        foreach (var handle in reader.GetAssemblyDefinition().GetCustomAttributes()) {
            var attribute = reader.GetCustomAttribute(handle);
            if (attribute.Constructor.Kind != HandleKind.MemberReference) continue;
            var parent = reader.GetMemberReference((MemberReferenceHandle)attribute.Constructor).Parent;
            if (parent.Kind != HandleKind.TypeReference) continue;
            var type = reader.GetTypeReference((TypeReferenceHandle)parent);
            if (reader.GetString(type.Namespace) == "System.Runtime.Versioning" && reader.GetString(type.Name) == "TargetFrameworkAttribute") {
                var blob = reader.GetBlobReader(attribute.Value); if (blob.ReadUInt16() != 1) return null; return blob.ReadSerializedString();
            }
        } return null;
    }
    static void Control(string name)
    {
        while (!Closing) {
            try {
                using var pipe = WindowsPeer.Create(name); pipe.WaitForConnection();
                int peer = WindowsPeer.Client(pipe);
                if (!WindowsPeer.Mapped(peer, Self) || Wire.Sha256(Self) != SelfHash) throw new InvalidDataException();
                using var launch = Wire.Parse(Wire.Read(pipe)); var e = launch.RootElement;
                Wire.Keys(e, "role", "dll", "arguments");
                string role = Wire.Text(e, "role"), dll = Wire.Text(e, "dll");
                if (role != "WEB" && role != "API") throw new InvalidDataException();
                string[] arguments = e.GetProperty("arguments").EnumerateArray().Select(x => x.GetString() ?? throw new InvalidDataException()).ToArray();
                if (arguments.Length > 32 || arguments.Any(a => a.Length > 1024)) throw new InvalidDataException();
                string? error = Launch(role, dll, arguments);
                Wire.Write(pipe, Wire.Json(new { state = error == null ? "OBSERVED" : "TRACE_STOPPED",
                    code = error == null ? "RW_S1_LAUNCHED" : "TRACE_STOPPED_RW_S1_" + error }));
            } catch { Code("LAUNCH_REFUSED"); }
        }
    }
    static string? Launch(string role, string input, string[] args)
    {
        string dll = Path.GetFullPath(input);
        if (!Path.IsPathFullyQualified(input) || !dll.EndsWith(".dll", StringComparison.OrdinalIgnoreCase) ||
            (File.GetAttributes(dll) & FileAttributes.ReparsePoint) != 0) return "REPO_WRITE_FORBIDDEN";
        bool s2 = S2 != null && role == "WEB";
        S2ParentLaunch? parentLaunch = null;
        try {
        string configPath = Path.ChangeExtension(dll, ".runtimeconfig.json");
        byte[] configBytes = File.ReadAllBytes(configPath);
        using var config = JsonDocument.Parse(configBytes); var options = config.RootElement.GetProperty("runtimeOptions");
        string tfm = Wire.Text(options, "tfm");
        if (!tfm.StartsWith("net", StringComparison.Ordinal) || !int.TryParse(tfm.Substring(3).Split('.')[0], out var clr) || clr < 5) return "TFM_INCOMPATIBLE";
        if (!AcceptedRuntimes.Contains(clr)) return "RUNTIME_NOT_TESTED";
        if (s2 && clr != 9) return "S2_RUNTIME_PROFILE";
        if (s2 && (Environment.GetEnvironmentVariable("CORECLR_ENABLE_PROFILING") == "1" ||
            Environment.GetEnvironmentVariable("COR_ENABLE_PROFILING") == "1")) return "S2_EXISTING_PROFILER";
        // Permit servicing patches only. Pin every framework to the tested CLR major,
        // then independently check the actual CLR major in the authenticated handshake.
        var frameworks = options.TryGetProperty("frameworks", out var list) ? list.EnumerateArray().ToArray() :
            options.TryGetProperty("framework", out var single) ? new[] { single } : Array.Empty<JsonElement>();
        if (!frameworks.Any(f => Wire.Text(f, "name") == "Microsoft.AspNetCore.App") || frameworks.Any(f =>
            !new[] { "Microsoft.AspNetCore.App", "Microsoft.NETCore.App" }.Contains(Wire.Text(f, "name")) ||
            !Version.TryParse(Wire.Text(f, "version"), out var v) || v.Major != clr)) return "HOST_UNSUPPORTED";
        if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("DOTNET_MODIFIABLE_ASSEMBLIES"))) return "HOT_RELOAD";
        string existing = Environment.GetEnvironmentVariable("DOTNET_STARTUP_HOOKS") ?? "";
        if (existing.Split(Path.PathSeparator).Any(p => p.Length > 0 && !string.Equals(p, Hook, StringComparison.OrdinalIgnoreCase))) return "EXISTING_HOOK_UNVERIFIED";
        if (s2) {
            try {
                parentLaunch = new S2ParentLaunch(dll);
                if (!configBytes.SequenceEqual(File.ReadAllBytes(configPath))) return "LAUNCH_REFUSED";
            } catch { return "LAUNCH_REFUSED"; }
        }
        lock (Children) {
            if (Children.TryGetValue(role, out var prior) && !prior.Process.HasExited) return "ROLE_SLOT";
            var c = new Child { Role = role, Clr = clr, Instance = Guid.NewGuid().ToString("D"), EntryMvid = Mvid(dll),
                PipeName = "trace-rw-" + Guid.NewGuid().ToString("N"), BrowserBootstrap = s2 && S2!.OwnsBrowserBootstrap(dll) };
            // Scan immutable local artifacts; no source/config/build/restore writes.
            foreach (string path in Directory.EnumerateFiles(Path.GetDirectoryName(dll)!, "*.dll")) {
                var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
                try {
                    using var pe = new PEReader(file, PEStreamOptions.LeaveOpen);
                    if (!pe.HasMetadata) { file.Dispose(); continue; }
                    var md = pe.GetMetadataReader();
                    foreach (var reference in md.AssemblyReferences) if (md.GetString(md.GetAssemblyReference(reference).Name) == "Microsoft.AspNetCore.Mvc.Razor.RuntimeCompilation") {
                        file.Dispose(); DisposeModules(c); return "RUNTIME_COMPILATION";
                    }
                    string mvid = md.GetGuid(md.GetModuleDefinition().Mvid).ToString("D");
                    var tokens = new HashSet<int>();
                    foreach (var type in md.TypeDefinitions) tokens.Add(System.Reflection.Metadata.Ecma335.MetadataTokens.GetToken(type));
                    foreach (var method in md.MethodDefinitions) tokens.Add(System.Reflection.Metadata.Ecma335.MetadataTokens.GetToken(method));
                    if (c.Metadata.ContainsKey(mvid)) { file.Dispose(); DisposeModules(c); return "ENTRY_MVID"; }
                    c.Metadata[mvid] = tokens; c.ModuleLocks[mvid] = file;
                } catch (BadImageFormatException) { file.Dispose(); }
            }
            if (s2 && !S2!.HasEntryTarget(c.EntryMvid, c.Metadata)) { DisposeModules(c); return "S2_ENTRY_TARGET"; }
            c.Pipe = WindowsPeer.Create(c.PipeName);
            var start = new ProcessStartInfo(parentLaunch?.Host ?? "dotnet") { UseShellExecute = false, CreateNoWindow = true,
                WorkingDirectory = Path.GetDirectoryName(dll)!, RedirectStandardOutput = true, RedirectStandardError = true };
            start.ArgumentList.Add("--roll-forward"); start.ArgumentList.Add("LatestPatch"); start.ArgumentList.Add(dll);
            foreach (var arg in args) start.ArgumentList.Add(arg);
            start.Environment["DOTNET_STARTUP_HOOKS"] = Hook;
            if (s2) S2!.Apply(start, Hook);
            else start.Environment["TRACE_RW_S2_ENABLE"] = "0";
            start.Environment["TRACE_RW_SESSION"] = Session; start.Environment["TRACE_RW_TOKEN"] = Wire.Hex(Token);
            start.Environment["TRACE_RW_INSTANCE"] = c.Instance; start.Environment["TRACE_RW_ROLE"] = role;
            start.Environment["TRACE_RW_PIPE"] = c.PipeName; start.Environment["TRACE_RW_RECEIVER_PID"] = Environment.ProcessId.ToString();
            start.Environment["TRACE_RW_RECEIVER_TICKS"] = WindowsPeer.Ticks(Environment.ProcessId).ToString();
            start.Environment["TRACE_RW_RECEIVER_PATH"] = Self; start.Environment["TRACE_RW_RECEIVER_HASH"] = SelfHash;
            start.Environment["TRACE_RW_S2_PARENT_PIPE"] = parentLaunch?.Endpoint ?? "";
            c.Process = Process.Start(start) ?? throw new InvalidDataException(); c.Ticks = c.Process.StartTime.ToUniversalTime().Ticks;
            if (parentLaunch != null) { c.ParentLaunch = parentLaunch; parentLaunch.Attach(c.Process); parentLaunch = null; }
            // Discard customer stdout/stderr; never persist or forward arbitrary application logs.
            c.Process.OutputDataReceived += (_, _) => { }; c.Process.ErrorDataReceived += (_, _) => { };
            c.Process.BeginOutputReadLine(); c.Process.BeginErrorReadLine();
            Children[role] = c;
            c.Process.EnableRaisingEvents = true; c.Process.Exited += (_, _) => Stop(c, "PROCESS_EPOCH");
            new Thread(() => Receive(c)) { IsBackground = true }.Start();
            new Thread(() => Deliver(c)) { IsBackground = true }.Start();
            return null;
        }
        } finally { parentLaunch?.Dispose(); }
    }
    static void DisposeModules(Child c) { foreach (var file in c.ModuleLocks.Values) file.Dispose(); c.ModuleLocks.Clear(); }
    static void Stop(Child c, string suffix)
    {
        lock (c.Sync) { if (c.Stopped) return; c.Stopped = true; c.Queue.Clear(); c.Signal.Set(); }
        try { c.Pipe.Dispose(); } catch { }
        c.ParentLaunch?.Dispose();
        DisposeModules(c);
        Emit(new { kind = "STOP", processInstanceId = c.Instance, state = "TRACE_STOPPED", code = "TRACE_STOPPED_RW_S1_" + suffix, confirmedClaims = 0 });
    }
    static void Receive(Child c)
    {
        try {
            using var connectDeadline = new Timer(_ => { if (!c.Admitted) Stop(c, "HANDSHAKE_REQUIRED"); }, null, 5000, Timeout.Infinite);
            c.Pipe.WaitForConnection(); int pid = WindowsPeer.Client(c.Pipe);
            if (pid != c.Process.Id) { Stop(c, "PEER_PID"); return; }
            if (WindowsPeer.Ticks(pid) != c.Ticks || c.Process.HasExited) { Stop(c, "PROCESS_EPOCH"); return; }
            string challenge = Wire.Hex(Wire.Random32());
            string serverTranscript = "SERVER|" + Session + "|" + c.Instance + "|" + challenge + "|" + Environment.ProcessId + "|" + WindowsPeer.Ticks(Environment.ProcessId);
            Wire.Write(c.Pipe, Wire.Json(new { protocol = 1, challenge, sessionId = Session, processInstanceId = c.Instance, serverProof = Wire.Mac(Token, serverTranscript) }));
            using var doc = Wire.Parse(Wire.Read(c.Pipe)); var h = doc.RootElement;
            Wire.Keys(h, "protocol", "sessionId", "processInstanceId", "role", "pid", "startTimeUtcTicks", "entryMvid", "hookMvid", "hookSha256", "clr", "capabilities", "challenge", "proof");
            if (h.GetProperty("clr").GetInt32() != c.Clr) { Stop(c, "TFM_INCOMPATIBLE"); return; }
            if (h.GetProperty("protocol").GetInt32() != 1 || Wire.Text(h, "sessionId") != Session || Wire.Text(h, "processInstanceId") != c.Instance ||
                Wire.Text(h, "challenge") != challenge) { Stop(c, "STALE_SESSION"); return; }
            if (h.GetProperty("pid").GetInt32() != pid || Wire.Text(h, "startTimeUtcTicks") != c.Ticks.ToString()) { Stop(c, "PROCESS_EPOCH"); return; }
            if (Wire.Text(h, "role") != c.Role) { Stop(c, "ROLE_SLOT"); return; }
            if (Wire.Text(h, "entryMvid") != c.EntryMvid) { Stop(c, "ENTRY_MVID"); return; }
            if (Wire.Text(h, "hookMvid") != HookMvid || Wire.Text(h, "hookSha256") != HookHash || Wire.Sha256(Hook) != HookHash) { Stop(c, "LOADED_HOOK_IDENTITY"); return; }
            if (!WindowsPeer.Mapped(pid, Hook)) { Stop(c, "HOOK_UNVERIFIED"); return; }
            if (Wire.Text(h, "capabilities") != "MVC_HTTP_W3C") { Stop(c, "CAPABILITY_UNKNOWN"); return; }
            string transcript = string.Join("|", new object[] { 1, Session, c.Instance, c.Role, pid, c.Ticks.ToString(), c.EntryMvid, HookMvid, HookHash, c.Clr, "MVC_HTTP_W3C", challenge });
            if (!Wire.EqualMac(Token, transcript, Wire.Text(h, "proof"))) { Stop(c, "AUTH"); return; }
            Emit(new { kind = "REGISTER", sessionId = Session, processInstanceId = c.Instance, role = c.Role,
                pid, startTimeUtcTicks = c.Ticks.ToString(), entryMvid = c.EntryMvid, browserBootstrap = c.BrowserBootstrap, confirmedClaims = 0 });
            Wire.Write(c.Pipe, Wire.Json(new { state = "OBSERVED" })); c.Admitted = true;
            while (!c.Stopped) {
                var bytes = Wire.Read(c.Pipe);
                using (var control = Wire.Parse(bytes)) {
                    var fault = control.RootElement;
                    if (Wire.Text(fault, "kind") == "FAULT") {
                        Wire.Keys(fault, "protocol", "sessionId", "processInstanceId", "kind", "code");
                        var closed = new[] { "COLLECTOR_ERROR", "INVALID_TYPE", "W3C_REQUIRED", "SINK_FULL", "SEQUENCE" };
                        string code = Wire.Text(fault, "code");
                        string? suffix = closed.FirstOrDefault(s => code == "TRACE_STOPPED_RW_S1_" + s);
                        if (suffix == null || Wire.Text(fault, "sessionId") != Session || Wire.Text(fault, "processInstanceId") != c.Instance) { Stop(c, "FORBIDDEN_FIELD"); return; }
                        Stop(c, suffix); return;
                    }
                }
                if (c.Process.HasExited || WindowsPeer.Ticks(pid) != c.Ticks) { Stop(c, "PROCESS_EPOCH"); return; }
                if (!Validate(c, bytes)) { Stop(c, "FORBIDDEN_FIELD"); return; }
                lock (c.Sync) {
                    if (c.Queue.Count >= 256) { Stop(c, "SINK_FULL"); return; }
                    c.Queue.Enqueue(bytes); c.Signal.Set();
                }
            }
        } catch { Stop(c, "CHANNEL_LOST"); }
    }
    static bool Validate(Child c, byte[] bytes)
    {
        using var doc = Wire.Parse(bytes); var e = doc.RootElement;
        string kind = Wire.Text(e, "kind");
        var keys = new List<string> { "protocol", "sessionId", "processInstanceId", "sequence", "kind", "requestId", "phase", "traceId", "spanId", "parentSpanId" };
        switch (kind) {
            case "REQUEST": break;
            case "ACTION": keys.AddRange(new[] { "actionMvid", "actionToken", "verb", "routeId" }); break;
            case "PAGE": keys.AddRange(new[] { "pageMvid", "pageToken", "pageInstanceId" }); break;
            case "HTTP_OUT": keys.AddRange(new[] { "outgoingId", "refitMvid", "refitToken", "verb" }); break;
            default: return false;
        }
        Wire.Keys(e, keys.ToArray());
        if (e.GetProperty("protocol").GetInt32() != 1 || Wire.Text(e, "sessionId") != Session || Wire.Text(e, "processInstanceId") != c.Instance ||
            e.GetProperty("sequence").GetInt64() != ++c.Sequence || e.GetProperty("requestId").GetInt64() <= 0 ||
            !new[] { "START", "STOP" }.Contains(Wire.Text(e, "phase"))) return false;
        foreach (string name in new[] { "traceId", "spanId", "parentSpanId" }) {
            string value = Wire.Text(e, name); int length = name == "traceId" ? 32 : 16;
            if (value.Length != length || value.Any(ch => !(ch >= '0' && ch <= '9' || ch >= 'a' && ch <= 'f')) ||
                name != "parentSpanId" && value.All(ch => ch == '0')) return false;
        }
        if (e.TryGetProperty("verb", out var verb) && !new[] { "GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS" }.Contains(verb.GetString())) return false;
        foreach (string prefix in new[] { "action", "page", "refit" }) {
            if (!e.TryGetProperty(prefix + "Mvid", out var mvid)) continue;
            string id = mvid.GetString() ?? ""; int token = e.GetProperty(prefix + "Token").GetInt32();
            if (!c.Metadata.TryGetValue(id, out var tokens) || !tokens.Contains(token)) return false;
            string identity = id + ":" + token;
            if (c.Announced.Add(identity)) Emit(new { kind = "METADATA", mvid = id, metadataToken = token,
                routeId = prefix == "action" ? token : 0, processInstanceId = c.Instance });
        }
        return true;
    }
    static void Deliver(Child c)
    {
        while (!c.Stopped) {
            byte[]? bytes = null; lock (c.Sync) if (c.Queue.Count > 0) bytes = c.Queue.Dequeue();
            if (bytes == null) { c.Signal.WaitOne(100); continue; }
            // Output has only validated, allow-listed numeric/identity fields. No disk fallback.
            lock (Output) Console.WriteLine(Encoding.UTF8.GetString(bytes));
        }
    }
    static int Client(string[] args)
    {
        // --launch pipe serverPID serverTicks receiverHash ROLE absolute.dll [application args]
        if (args.Length < 7) return 2;
        string self = Assembly.GetExecutingAssembly().Location;
        if (Wire.Sha256(self) != args[4]) return 4;
        using var pipe = new NamedPipeClientStream(".", args[1], PipeDirection.InOut); pipe.Connect(100);
        using var timeout = new Timer(_ => pipe.Dispose(), null, 5000, Timeout.Infinite);
        int pid = int.Parse(args[2]);
        if (WindowsPeer.Server(pipe) != pid || WindowsPeer.Ticks(pid).ToString() != args[3] || !WindowsPeer.Mapped(pid, self)) return 4;
        Wire.Write(pipe, Wire.Json(new { role = args[5], dll = args[6], arguments = args.Skip(7).ToArray() }));
        using var reply = Wire.Parse(Wire.Read(pipe));
        string state = Wire.Text(reply.RootElement, "state");
        // Never print application arguments or authentication material.
        Console.WriteLine(Wire.Text(reply.RootElement, "code")); return state == "OBSERVED" ? 0 : 1;
    }
}
