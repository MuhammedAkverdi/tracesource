using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Reflection;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Trace.RuntimeWitness;

public class SmokeController : Controller
{
    [HttpGet("/witness")]
    public async Task<IActionResult> Index()
    {
        if (Environment.GetEnvironmentVariable("SMOKE_ROLE") == "WEB") {
            using var http = new HttpClient();
            using var result = await http.GetAsync(Environment.GetEnvironmentVariable("SMOKE_API") + "/witness");
            if (!result.IsSuccessStatusCode) return StatusCode(503);
        }
        return View();
    }
}
public class SmokeStartup
{
    public void ConfigureServices(IServiceCollection services) => services.AddControllersWithViews();
    public void Configure(IApplicationBuilder app) {
        app.UseRouting(); app.UseEndpoints(endpoints => {
            endpoints.MapGet("/health", async context => await context.Response.WriteAsync("ok"));
            endpoints.MapControllers();
        });
    }
}
internal static class Program
{
    sealed class Peer
    {
        internal string Role = "", Instance = Guid.NewGuid().ToString("D"), Name = "trace-smoke-" + Guid.NewGuid().ToString("N");
        internal Process Process = null!; internal NamedPipeServerStream Pipe = null!;
        internal bool Handshake; internal int Stage; internal List<JsonElement> Events = new List<JsonElement>();
    }
    static readonly byte[] Token = Wire.Random32(); static readonly string Session = Guid.NewGuid().ToString("D");
    static async Task<int> Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--refit-key") {
            var assembly = Assembly.LoadFrom(args[1]);
            var type = assembly.GetType("Refit.HttpRequestMessageOptions", true)!;
            Console.WriteLine(type.GetProperty("RestMethodInfo", BindingFlags.Public | BindingFlags.Static)?.GetValue(null)?.ToString()); return 0;
        }
        if (args.Length > 0 && args[0] == "--app") {
            await Host.CreateDefaultBuilder(args.Skip(1).ToArray()).ConfigureLogging(logging => logging.ClearProviders())
                .ConfigureWebHostDefaults(web => web.UseStartup<SmokeStartup>()).Build().RunAsync(); return 0;
        }
        if (args.Length != 1) return 2;
        string hook = Path.GetFullPath(args[0]), self = Assembly.GetExecutingAssembly().Location;
        string hookHash = Wire.Sha256(hook), selfHash = Wire.Sha256(self);
        var children = new List<Peer>(); var readers = new List<Task>(); bool survived = false; int httpStatus = 0;
        try {
            using var deadline = new Timer(_ => { foreach (var peer in children) { try { peer.Pipe.Dispose(); if (!peer.Process.HasExited) peer.Process.Kill(true); } catch { } } }, null, 10000, Timeout.Infinite);
            using var lockedHook = new FileStream(hook, FileMode.Open, FileAccess.Read, FileShare.Read);
            string api = "http://127.0.0.1:" + Port(), web = "http://127.0.0.1:" + Port();
            foreach (var item in new[] { (role: "API", url: api), (role: "WEB", url: web) }) {
                var peer = new Peer { Role = item.role }; peer.Pipe = WindowsPeer.Create(peer.Name); children.Add(peer);
                var start = new ProcessStartInfo("dotnet") { UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardOutput = true, RedirectStandardError = true };
                start.ArgumentList.Add(self); start.ArgumentList.Add("--app"); start.ArgumentList.Add("--urls"); start.ArgumentList.Add(item.url);
                start.Environment["DOTNET_STARTUP_HOOKS"] = hook;
                start.Environment["TRACE_RW_PIPE"] = peer.Name; start.Environment["TRACE_RW_SESSION"] = Session;
                start.Environment["TRACE_RW_INSTANCE"] = peer.Instance; start.Environment["TRACE_RW_ROLE"] = peer.Role;
                start.Environment["TRACE_RW_TOKEN"] = Wire.Hex(Token); start.Environment["TRACE_RW_RECEIVER_PID"] = Environment.ProcessId.ToString();
                start.Environment["TRACE_RW_RECEIVER_TICKS"] = WindowsPeer.Ticks(Environment.ProcessId).ToString();
                start.Environment["TRACE_RW_RECEIVER_PATH"] = self; start.Environment["TRACE_RW_RECEIVER_HASH"] = selfHash;
                start.Environment["DOTNET_MODIFIABLE_ASSEMBLIES"] = "";
                start.Environment["SMOKE_ROLE"] = item.role; start.Environment["SMOKE_API"] = api;
                peer.Process = Process.Start(start)!;
                peer.Process.OutputDataReceived += (_, _) => { }; peer.Process.ErrorDataReceived += (_, _) => { };
                peer.Process.BeginOutputReadLine(); peer.Process.BeginErrorReadLine();
                readers.Add(Task.Run(() => Read(peer, hook, hookHash)));
                await Ready(item.url, peer.Process);
            }
            using var client = new HttpClient();
            using (var result = await client.GetAsync(web + "/witness")) { httpStatus = (int)result.StatusCode; if (!result.IsSuccessStatusCode) throw new InvalidDataException(); }
            await Task.Delay(250);
            children[1].Pipe.Dispose();
            using (var result = await client.GetAsync(web + "/witness")) survived = result.IsSuccessStatusCode;
            foreach (var peer in children) { peer.Pipe.Dispose(); if (!peer.Process.HasExited) peer.Process.Kill(true); }
            await Task.WhenAll(readers);
            bool handshake = children.All(c => c.Handshake), mvc = children.All(c => c.Events.Any(e => Wire.Text(e, "kind") == "ACTION"));
            bool pages = children.All(c => c.Events.Any(e => Wire.Text(e, "kind") == "PAGE"));
            bool outgoing = children[1].Events.Any(e => Wire.Text(e, "kind") == "HTTP_OUT");
            bool pass = handshake && mvc && pages && outgoing && survived;
            Console.WriteLine(JsonSerializer.Serialize(new { diagnosticClr = Environment.Version.Major, hookTfmAcceptance = "NOT_RUN",
                handshake, mvc, pages, outgoing, brokenSinkSurvival = survived, pass,
                peers = children.Select(c => new { role = c.Role, stage = c.Stage, events = c.Events.Count }),
                records = children.SelectMany(c => c.Events) }));
            return pass ? 0 : 1;
        } catch { Console.WriteLine(JsonSerializer.Serialize(new { pass = false, code = "SMOKE_FAILED", httpStatus, stages = children.Select(c => c.Stage) })); return 1; }
        finally { foreach (var peer in children) { try { peer.Pipe.Dispose(); if (!peer.Process.HasExited) peer.Process.Kill(true); } catch { } } Array.Clear(Token, 0, Token.Length); }
    }
    static void Read(Peer c, string hook, string hookHash)
    {
        try {
            c.Stage = 1; c.Pipe.WaitForConnection(); c.Stage = 2;
            int pid = WindowsPeer.Client(c.Pipe); if (pid != c.Process.Id) throw new InvalidDataException();
            string challenge = Wire.Hex(Wire.Random32());
            Wire.Write(c.Pipe, Wire.Json(new { protocol = 1, challenge, sessionId = Session, processInstanceId = c.Instance,
                serverProof = Wire.Mac(Token, "SERVER|" + Session + "|" + c.Instance + "|" + challenge + "|" + Environment.ProcessId + "|" + WindowsPeer.Ticks(Environment.ProcessId)) }));
            c.Stage = 3; using var doc = Wire.Parse(Wire.Read(c.Pipe)); var e = doc.RootElement;
            string transcript = string.Join("|", new object[] { 1, Session, c.Instance, c.Role, pid, WindowsPeer.Ticks(pid).ToString(),
                Wire.Text(e, "entryMvid"), Wire.Text(e, "hookMvid"), hookHash, Environment.Version.Major, "MVC_HTTP_W3C", challenge });
            c.Stage = 4;
            if (e.GetProperty("clr").GetInt32() != Environment.Version.Major || Wire.Text(e, "hookSha256") != hookHash || !Wire.EqualMac(Token, transcript, Wire.Text(e, "proof")) || !WindowsPeer.Mapped(pid, hook)) throw new InvalidDataException();
            c.Handshake = true; Wire.Write(c.Pipe, Wire.Json(new { state = "OBSERVED" })); c.Stage = 5;
            for (;;) { var bytes = Wire.Read(c.Pipe); using var packet = Wire.Parse(bytes); c.Events.Add(packet.RootElement.Clone()); }
        } catch { }
    }
    static int Port() { var listener = new TcpListener(IPAddress.Loopback, 0); listener.Start(); int port = ((IPEndPoint)listener.LocalEndpoint).Port; listener.Stop(); return port; }
    static async Task Ready(string url, Process p)
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromMilliseconds(200) };
        for (int i = 0; i < 100; i++) {
            if (p.HasExited) throw new InvalidDataException();
            try { using var r = await http.GetAsync(url + "/health"); if (r.IsSuccessStatusCode) return; } catch { }
            await Task.Delay(50);
        } throw new TimeoutException();
    }
}
