using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Net.Http;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Threading;
using Trace.RuntimeWitness;

// Global type/signature required by DOTNET_STARTUP_HOOKS. No ASP.NET/Refit dependency.
public static class StartupHook
{
    static readonly object WriteSync = new object();
    static readonly ConcurrentQueue<byte[]> Pending = new ConcurrentQueue<byte[]>();
    static readonly AutoResetEvent Signal = new AutoResetEvent(false);
    static readonly List<IDisposable> Subscriptions = new List<IDisposable>();
    static readonly ConcurrentDictionary<string, long> Requests = new ConcurrentDictionary<string, long>();
    static readonly ConcurrentDictionary<long, byte> ActiveActions = new ConcurrentDictionary<long, byte>();
    static readonly ConditionalWeakTable<object, Id> Ids = new ConditionalWeakTable<object, Id>();
    static NamedPipeClientStream? Pipe;
    static string Session = "", Instance = "";
    static long NextId, Sequence; static int PendingCount;
    static volatile bool Admitted, Stopped;
    sealed class Id { internal long Value = Interlocked.Increment(ref NextId); }
    public static void Initialize()
    {
        if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("TRACE_RW_PIPE"))) return;
        // Never throw into the customer's CLR startup.
        try { var thread = new Thread(Connect) { IsBackground = true, Name = "TRACE witness" }; thread.Start(); }
        catch { Stopped = true; }
    }
    static string Env(string key) => Environment.GetEnvironmentVariable(key) ?? throw new InvalidDataException();
    static void Connect()
    {
        byte[]? token = null;
        try {
            Session = Env("TRACE_RW_SESSION"); Instance = Env("TRACE_RW_INSTANCE");
            string role = Env("TRACE_RW_ROLE"), pipeName = Env("TRACE_RW_PIPE");
            int serverPid = int.Parse(Env("TRACE_RW_RECEIVER_PID")); long serverTicks = long.Parse(Env("TRACE_RW_RECEIVER_TICKS"));
            string receiverPath = Env("TRACE_RW_RECEIVER_PATH"), receiverHash = Env("TRACE_RW_RECEIVER_HASH");
            token = Wire.Unhex(Env("TRACE_RW_TOKEN")); Environment.SetEnvironmentVariable("TRACE_RW_TOKEN", null);
            var entry = Assembly.GetEntryAssembly();
            for (int i = 0; entry == null && i < 100; i++) { Thread.Sleep(10); entry = Assembly.GetEntryAssembly(); }
            if (entry == null || !Capabilities()) { Stopped = true; return; }
            Pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous); Pipe.Connect(100);
            using var deadline = new Timer(_ => { if (!Admitted) { Stopped = true; Pipe?.Dispose(); } }, null, 5000, Timeout.Infinite);
            if (WindowsPeer.Server(Pipe) != serverPid || WindowsPeer.Ticks(serverPid) != serverTicks ||
                Wire.Sha256(receiverPath) != receiverHash || !WindowsPeer.Mapped(serverPid, receiverPath)) throw new InvalidDataException();
            using var hello = Wire.Parse(Wire.Read(Pipe)); var h = hello.RootElement;
            Wire.Keys(h, "protocol", "challenge", "sessionId", "processInstanceId", "serverProof");
            string challenge = Wire.Text(h, "challenge");
            if (h.GetProperty("protocol").GetInt32() != 1 || Wire.Text(h, "sessionId") != Session ||
                Wire.Text(h, "processInstanceId") != Instance ||
                !Wire.EqualMac(token, "SERVER|" + Session + "|" + Instance + "|" + challenge + "|" + serverPid + "|" + serverTicks, Wire.Text(h, "serverProof"))) throw new InvalidDataException();
            var assembly = typeof(StartupHook).Assembly;
            string hookMvid = assembly.ManifestModule.ModuleVersionId.ToString("D");
            string hookHash = Wire.Sha256(assembly.Location), entryMvid = entry.ManifestModule.ModuleVersionId.ToString("D");
            int pid = Process.GetCurrentProcess().Id; string ticks = WindowsPeer.Ticks(pid).ToString();
            string transcript = string.Join("|", new object[] { 1, Session, Instance, role, pid, ticks, entryMvid, hookMvid, hookHash, Environment.Version.Major, "MVC_HTTP_W3C", challenge });
            Wire.Write(Pipe, Wire.Json(new { protocol = 1, sessionId = Session, processInstanceId = Instance, role, pid,
                startTimeUtcTicks = ticks, entryMvid, hookMvid, hookSha256 = hookHash, clr = Environment.Version.Major, capabilities = "MVC_HTTP_W3C", challenge,
                proof = Wire.Mac(token, transcript) }));
            using var ack = Wire.Parse(Wire.Read(Pipe));
            Wire.Keys(ack.RootElement, "state");
            if (Wire.Text(ack.RootElement, "state") != "OBSERVED") throw new InvalidDataException();
            Admitted = true; Array.Clear(token, 0, token.Length);
            Subscriptions.Add(DiagnosticListener.AllListeners.Subscribe(new Listeners()));
            using var workerDeadline = new Timer(_ => { if (Volatile.Read(ref Writing) != 0 &&
                Stopwatch.GetTimestamp() - Volatile.Read(ref WriteStarted) > Stopwatch.Frequency / 10) Stop(); }, null, 100, 50);
            var ordered = new SortedDictionary<long, byte[]>(); long expected = 1, gapStarted = 0;
            while (!Stopped) {
                while (Pending.TryDequeue(out var received)) {
                    using var record = Wire.Parse(received); ordered.Add(record.RootElement.GetProperty("sequence").GetInt64(), received);
                }
                if (!ordered.TryGetValue(expected, out var bytes)) {
                    if (ordered.Count > 0) {
                        if (gapStarted == 0) gapStarted = Stopwatch.GetTimestamp();
                        if (Stopwatch.GetTimestamp() - gapStarted > Stopwatch.Frequency / 10) { Stop("SEQUENCE"); break; }
                    }
                    Signal.WaitOne(10); continue;
                }
                ordered.Remove(expected++); gapStarted = 0; Interlocked.Decrement(ref PendingCount);
                Volatile.Write(ref WriteStarted, Stopwatch.GetTimestamp()); Volatile.Write(ref Writing, 1);
                try { lock (WriteSync) Wire.Write(Pipe, bytes); } finally { Volatile.Write(ref Writing, 0); }
            }
        } catch {
            try { if (Pipe?.IsConnected == true) {
                using var errorDeadline = new Timer(_ => { try { Pipe.Dispose(); } catch { } }, null, 100, Timeout.Infinite);
                Wire.Write(Pipe, Wire.Json(new { protocol = 1, sessionId = Session, processInstanceId = Instance,
                    kind = "FAULT", code = "TRACE_STOPPED_RW_S1_COLLECTOR_ERROR" }));
            } } catch { }
            Stop();
        }
        finally { if (token != null) Array.Clear(token, 0, token.Length); Pipe?.Dispose(); }
    }
    static int Writing; static long WriteStarted;
    static bool Capabilities()
    {
        if (Environment.Version.Major < 5 || !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("DOTNET_MODIFIABLE_ASSEMBLIES"))) return false;
        // Reflection only: MetadataUpdater does not exist on all CLR5 installations.
        var updater = Type.GetType("System.Reflection.Metadata.MetadataUpdater, System.Private.CoreLib", false);
        var supported = updater?.GetProperty("IsSupported", BindingFlags.Public | BindingFlags.Static)?.GetValue(null);
        if (supported is bool enabled && enabled) return false;
        if (Environment.Version.Major > 5 && !(supported is bool)) return false;
        foreach (var a in AppDomain.CurrentDomain.GetAssemblies()) if (a.GetName().Name == "Microsoft.AspNetCore.Mvc.Razor.RuntimeCompilation") return false;
        AppDomain.CurrentDomain.AssemblyLoad += (_, e) => {
            if (e.LoadedAssembly.GetName().Name == "Microsoft.AspNetCore.Mvc.Razor.RuntimeCompilation") Stop();
        };
        return true;
    }
    static void Stop(string code = "COLLECTOR_ERROR")
    {
        if (Stopped) return;
        Stopped = true; Admitted = false; Signal.Set();
        // Callback does not perform pipe I/O or wait for disposal.
        ThreadPool.QueueUserWorkItem(_ => {
            try {
                if (Pipe != null && Pipe.IsConnected && Monitor.TryEnter(WriteSync)) {
                    try {
                        using var deadline = new Timer(__ => { try { Pipe.Dispose(); } catch { } }, null, 100, Timeout.Infinite);
                        Wire.Write(Pipe, Wire.Json(new { protocol = 1, sessionId = Session, processInstanceId = Instance,
                            kind = "FAULT", code = "TRACE_STOPPED_RW_S1_" + code }));
                    } finally { Monitor.Exit(WriteSync); }
                }
            } catch { } finally { try { Pipe?.Dispose(); } catch { } }
        });
    }
    static object? Read(object? value, string name)
    { return value?.GetType().GetProperty(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.IgnoreCase)?.GetValue(value); }
    sealed class Listeners : IObserver<DiagnosticListener>
    {
        public void OnNext(DiagnosticListener listener) {
            if (listener.Name == "Microsoft.AspNetCore" || listener.Name == "HttpHandlerDiagnosticListener")
                Subscriptions.Add(listener.Subscribe(new Events(), Enabled));
        }
        public void OnError(Exception _) => Stop(); public void OnCompleted() { }
    }
    static bool Enabled(string name) => name == "Microsoft.AspNetCore" || name == "Microsoft.AspNetCore.Hosting.HttpRequestIn" ||
        name == "System.Net.Http.HttpRequestOut" || name == "Microsoft.AspNetCore.Hosting.HttpRequestIn.Start" ||
        name == "Microsoft.AspNetCore.Hosting.HttpRequestIn.Stop" || name == "Microsoft.AspNetCore.Mvc.BeforeAction" ||
        name == "Microsoft.AspNetCore.Mvc.AfterAction" || name == "Microsoft.AspNetCore.Mvc.Razor.BeforeViewPage" ||
        name == "Microsoft.AspNetCore.Mvc.Razor.AfterViewPage" || name == "System.Net.Http.HttpRequestOut.Start" ||
        name == "System.Net.Http.HttpRequestOut.Stop";
    sealed class Events : IObserver<KeyValuePair<string, object?>>
    {
        public void OnNext(KeyValuePair<string, object?> value) {
            if (!Admitted || Stopped) return;
            if (!value.Key.EndsWith(".Start", StringComparison.Ordinal) && !value.Key.EndsWith(".Stop", StringComparison.Ordinal) &&
                !value.Key.EndsWith("Action", StringComparison.Ordinal) && !value.Key.EndsWith("ViewPage", StringComparison.Ordinal)) return;
            try { Observe(value.Key, value.Value); } catch { Stop("INVALID_TYPE"); }
        }
        public void OnError(Exception _) => Stop(); public void OnCompleted() { }
    }
    static void Observe(string name, object? payload)
    {
        var a = Activity.Current; if (a == null || a.IdFormat != ActivityIdFormat.W3C) { Stop("W3C_REQUIRED"); return; }
        string trace = a.TraceId.ToHexString(), span = a.SpanId.ToHexString(), parent = a.ParentSpanId.ToHexString();
        string phase = name.EndsWith(".Start", StringComparison.Ordinal) || name.Contains(".Before") ? "START" : "STOP";
        var values = new Dictionary<string, object> { ["protocol"] = 1, ["sessionId"] = Session,
            ["processInstanceId"] = Instance, ["phase"] = phase,
            ["traceId"] = trace, ["spanId"] = span, ["parentSpanId"] = parent };
        long requestId;
        if (name.Contains("HttpRequestIn.")) {
            string key = trace + ":" + span;
            if (phase == "START") {
                if (Requests.ContainsKey(key) || Requests.Count >= 256) { Stop(); return; }
                requestId = Interlocked.Increment(ref NextId);
                if (!Requests.TryAdd(key, requestId)) { Stop("SEQUENCE"); return; }
            } else if (!Requests.TryGetValue(key, out requestId)) { Stop(); return; }
            values["kind"] = "REQUEST"; values["requestId"] = requestId;
            if (phase == "STOP") { Requests.TryRemove(key, out _); ActiveActions.TryRemove(requestId, out _); }
        } else if (name.Contains("HttpRequestOut.")) {
            var request = Read(payload, "Request") as HttpRequestMessage; if (request == null) { Stop(); return; }
            if (!Requests.TryGetValue(trace + ":" + parent, out requestId) || !ActiveActions.ContainsKey(requestId))
                requestId = Ids.GetValue(request, _ => new Id()).Value;
            values["kind"] = "HTTP_OUT"; values["requestId"] = requestId;
            values["outgoingId"] = Ids.GetValue(request, _ => new Id()).Value; values["verb"] = Verb(request.Method.Method);
            MethodInfo? refit = null;
            // Only pinned Refit 8 metadata keys, no arbitrary option property getters.
            foreach (var option in request.Options) {
                if (option.Key == "Refit.RestMethodInfo" && option.Value?.GetType().Assembly.GetName().Name == "Refit" &&
                    option.Value.GetType().Assembly.GetName().Version?.Major == 8)
                    refit = Read(option.Value, "MethodInfo") as MethodInfo;
            }
            if (refit != null) { values["refitMvid"] = refit.Module.ModuleVersionId.ToString("D"); values["refitToken"] = refit.MetadataToken; }
        } else {
            if (!Requests.TryGetValue(trace + ":" + span, out requestId)) { Stop(); return; }
            values["requestId"] = requestId;
            if (name.EndsWith("Action", StringComparison.Ordinal)) {
                var method = Read(Read(payload, "ActionDescriptor"), "MethodInfo") as MethodInfo;
                if (method == null) { Stop(); return; }
                values["kind"] = "ACTION"; values["actionMvid"] = method.Module.ModuleVersionId.ToString("D");
                values["actionToken"] = method.MetadataToken; values["routeId"] = method.MetadataToken;
                values["verb"] = Verb(Read(Read(Read(payload, "HttpContext"), "Request"), "Method") as string);
                if (phase == "START") { if (!ActiveActions.TryAdd(requestId, 0)) { Stop(); return; } }
                else if (!ActiveActions.TryRemove(requestId, out _)) { Stop(); return; }
            } else {
                var page = Read(payload, "Page"); if (page == null) { Stop(); return; }
                var type = page.GetType(); values["kind"] = "PAGE"; values["pageMvid"] = type.Module.ModuleVersionId.ToString("D");
                values["pageToken"] = type.MetadataToken; values["pageInstanceId"] = Ids.GetValue(page, _ => new Id()).Value;
            }
        }
        values["sequence"] = Interlocked.Increment(ref Sequence);
        var bytes = Wire.Json(values);
        if (bytes.Length > 4096 || Interlocked.Increment(ref PendingCount) > 256) { Stop("SINK_FULL"); return; }
        Pending.Enqueue(bytes); Signal.Set();
    }
    static string Verb(string? verb) {
        switch (verb) { case "GET": case "POST": case "PUT": case "DELETE": case "PATCH": case "HEAD": case "OPTIONS": return verb; default: throw new InvalidDataException(); }
    }
}
