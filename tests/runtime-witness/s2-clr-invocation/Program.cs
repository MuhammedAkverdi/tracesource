using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Trace.RuntimeWitness.SpikeFixture
{
    // Only structural IDs and enum outcomes cross the native/managed boundary.
    [StructLayout(LayoutKind.Sequential)]
    struct NativeEvent
    {
        internal ulong Sequence, Invocation, Parent;
        internal uint Target, Thread, Phase, Outcome;
    }
    static class Native
    {
        [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] internal static extern uint SpikeState();
        [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] internal static extern uint SpikeFault();
        [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] internal static extern uint SpikeFaultSite();
        [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] internal static extern uint SpikePendingUnwind();
        [DllImport("TraceClrInvocationSpike", CallingConvention=CallingConvention.Cdecl)] static extern unsafe uint SpikeRead(NativeEvent* events,uint capacity);
        static IntPtr Library;
        internal static void Load(string path)
        {
            Library=NativeLibrary.Load(path);
            NativeLibrary.SetDllImportResolver(typeof(Native).Assembly, (name, _, _) => name=="TraceClrInvocationSpike" ? Library : IntPtr.Zero);
        }
        internal static unsafe NativeEvent[] Read()
        {
            var values=new NativeEvent[8192];
            fixed(NativeEvent* pointer=values) { return values.Take(checked((int)SpikeRead(pointer,8192))).ToArray(); }
        }
    }
    static class Bodies
    {
        internal static int SyncCalls, ThrowCalls, CaughtCalls, RecursiveCalls, BeforeAwait, AfterAwait, NeverCalls;
        internal static int FinallyCalls, FinallyCompleted, FinallyEarlyStop, RecursiveCatchCalls, LastErrorCalls;
        internal static int RethrowCalls, FilterCalls, FilterBodyCalls;
        internal static readonly TaskCompletionSource<bool> Continue=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        [MethodImpl(MethodImplOptions.NoInlining)] internal static double Sync(int number,double floating)
        { Interlocked.Increment(ref SyncCalls); return floating*2.0+number; }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static int Throws()
        { Interlocked.Increment(ref ThrowCalls); throw new InvalidOperationException("SYNTHETIC_EXCEPTION_CANARY_RW_S2"); }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static int Catches()
        { Interlocked.Increment(ref CaughtCalls); try { return Throws(); } catch(InvalidOperationException) { return 17; } }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static int Recursive(int depth)
        { Interlocked.Increment(ref RecursiveCalls); return depth==0 ? 1 : 1+Recursive(depth-1); }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static async Task<int> Async()
        { Interlocked.Increment(ref BeforeAwait); await Continue.Task; Interlocked.Increment(ref AfterAwait); return 23; }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static int Never()
        { Interlocked.Increment(ref NeverCalls); return 0; }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static int FinallyThrows()
        {
            Interlocked.Increment(ref FinallyCalls);
            try { return Throws(); }
            finally {
                if(Native.Read().Any(e=>e.Target==11&&e.Phase==2)) FinallyEarlyStop++;
                FinallyCompleted++;
            }
        }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static int RecursiveCatch(int depth)
        {
            Interlocked.Increment(ref RecursiveCatchCalls);
            if(depth==0) throw new InvalidOperationException("SYNTHETIC_RECURSIVE_CANARY_RW_S2");
            if(depth==2) { try { return RecursiveCatch(depth-1); } catch(InvalidOperationException) { return 31; } }
            return RecursiveCatch(depth-1);
        }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static void LastError()
        { Interlocked.Increment(ref LastErrorCalls); Win32.SetLastError(5); }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static int Rethrows()
        {
            Interlocked.Increment(ref RethrowCalls);
            try { return Throws(); } catch(InvalidOperationException) { throw; }
        }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static int FilterCatches()
        {
            Interlocked.Increment(ref FilterCalls);
            try { return Throws(); } catch(InvalidOperationException) when(FilterBody()) { return 37; }
        }
        [MethodImpl(MethodImplOptions.NoInlining)] internal static bool FilterBody()
        {
            Interlocked.Increment(ref FilterBodyCalls);
            // Nested exception during first-pass search, before outer unwind.
            try { Throws(); return false; } catch(InvalidOperationException) { return true; }
        }
    }
    static class Win32
    {
        [DllImport("kernel32.dll")] internal static extern uint GetLastError();
        [DllImport("kernel32.dll")] internal static extern void SetLastError(uint error);
    }
    class BaseBody
    {
        internal static int Calls;
        [MethodImpl(MethodImplOptions.NoInlining)] public virtual int Execute() { Interlocked.Increment(ref Calls); return 11; }
    }
    sealed class DerivedBody : BaseBody
    {
        internal static int DerivedCalls;
        [MethodImpl(MethodImplOptions.NoInlining)] public override int Execute() { Interlocked.Increment(ref DerivedCalls); return 19; }
    }
    sealed class ShortCircuit : IActionFilter
    {
        public void OnActionExecuting(ActionExecutingContext context) { context.Result=new StatusCodeResult(409); }
        public void OnActionExecuted(ActionExecutedContext context) { }
    }
    // Fixture-only ownership oracle. Neither slot nor Task/HTTP context is sent
    // to the native producer. Reverse completion distinguishes actual requests
    // from a lexical method pair or a shared method token.
    static class AsyncRequests
    {
        internal static readonly TaskCompletionSource<bool>[] Started={NewSignal(),NewSignal()};
        internal static readonly TaskCompletionSource<bool>[] Release={NewSignal(),NewSignal()};
        internal static readonly int[] Before=new int[2],After=new int[2];
        static TaskCompletionSource<bool> NewSignal() => new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
    }
    [Route("probe")]
    public sealed class ProbeController : ControllerBase
    {
        internal static int ExecutedCalls, SkippedCalls;
        [HttpGet("execute")]
        [MethodImpl(MethodImplOptions.NoInlining)] public IActionResult Executed() { Interlocked.Increment(ref ExecutedCalls); return Ok(); }
        [HttpGet("skip")][ServiceFilter(typeof(ShortCircuit))]
        [MethodImpl(MethodImplOptions.NoInlining)] public IActionResult Skipped() { Interlocked.Increment(ref SkippedCalls); return Ok(); }
        [HttpGet("await/{slot:int}")]
        [MethodImpl(MethodImplOptions.NoInlining)] public async Task<int> Awaited(int slot)
        {
            if(slot<0||slot>1) throw new InvalidOperationException();
            Interlocked.Increment(ref AsyncRequests.Before[slot]);
            AsyncRequests.Started[slot].TrySetResult(true);
            await AsyncRequests.Release[slot].Task;
            Interlocked.Increment(ref AsyncRequests.After[slot]);
            return slot;
        }
    }
    sealed class MvcObserver : IObserver<DiagnosticListener>, IObserver<KeyValuePair<string,object?>> , IDisposable
    {
        readonly List<IDisposable> subscriptions=new List<IDisposable>();
        internal int Starts, Stops;
        public void OnNext(DiagnosticListener listener)
        {
            if(listener.Name=="Microsoft.AspNetCore") subscriptions.Add(listener.Subscribe(this,
                name=>name=="Microsoft.AspNetCore.Mvc.BeforeAction"||name=="Microsoft.AspNetCore.Mvc.AfterAction"));
        }
        public void OnNext(KeyValuePair<string,object?> value)
        {
            // S1 invoker events are counted, never used as CLR method evidence.
            if(value.Key=="Microsoft.AspNetCore.Mvc.BeforeAction") Interlocked.Increment(ref Starts);
            if(value.Key=="Microsoft.AspNetCore.Mvc.AfterAction") Interlocked.Increment(ref Stops);
        }
        public void OnCompleted() { }
        public void OnError(Exception _) { }
        public void Dispose() { foreach(var subscription in subscriptions) subscription.Dispose(); }
    }
    static class Program
    {
        static readonly MethodInfo[] Methods={
            typeof(Bodies).GetMethod("Sync",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(Bodies).GetMethod("Throws",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(Bodies).GetMethod("Catches",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(Bodies).GetMethod("Recursive",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(Bodies).GetMethod("Async",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(Bodies).GetMethod("Never",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(BaseBody).GetMethod("Execute")!, typeof(DerivedBody).GetMethod("Execute")!,
            typeof(ProbeController).GetMethod("Executed")!,typeof(ProbeController).GetMethod("Skipped")!,
            typeof(Bodies).GetMethod("FinallyThrows",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(Bodies).GetMethod("RecursiveCatch",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(Bodies).GetMethod("LastError",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(ProbeController).GetMethod("Awaited")!,
            typeof(Bodies).GetMethod("Rethrows",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(Bodies).GetMethod("FilterCatches",BindingFlags.Static|BindingFlags.NonPublic)!,
            typeof(Bodies).GetMethod("FilterBody",BindingFlags.Static|BindingFlags.NonPublic)!
        };
        static int passed, failed;
        static readonly List<string> failures=new List<string>();
        static void Check(bool value,string name) { if(value) passed++; else { failed++; failures.Add(name); } }
        static void Emit(object value) { Console.WriteLine(JsonSerializer.Serialize(value)); }
        static string Hash(string path) { using var file=File.OpenRead(path); using var sha=SHA256.Create(); return BitConverter.ToString(sha.ComputeHash(file)).Replace("-","").ToLowerInvariant(); }
        static async Task<int> Main(string[] args)
        {
            try {
                if(args.Length==3&&args[0]=="--fixture") return await Fixture(args[1],args[2]);
                if(args.Length!=1) { Emit(new { state="NOT_RUN",code="NATIVE_SPIKE_PATH_REQUIRED" }); return 3; }
                return await Run(Path.GetFullPath(args[0]));
            } catch {
                // No runtime exception details, URLs, headers, bodies, or raw event records.
                Emit(new { state="FAIL",code="CLR_SPIKE_FIXTURE_FAILED",passed,failed,failures,confirmedClaims=0,wrongConfirmed=0 }); return 1;
            }
        }
        static async Task<int> Run(string profiler)
        {
            string self=typeof(Program).Assembly.Location;
            using var nativeLock=new FileStream(profiler,FileMode.Open,FileAccess.Read,FileShare.Read);
            using var fixtureLock=new FileStream(self,FileMode.Open,FileAccess.Read,FileShare.Read);
            string nativeHash=Hash(profiler),fixtureHash=Hash(self);
            string exact=string.Join(",",Methods.Select(method=>method.Module.ModuleVersionId.ToString("D")+":"+method.MetadataToken.ToString("x8")));
            string dotnet=Environment.GetEnvironmentVariable("TRACE_RW_DOTNET_EXE")??Environment.GetEnvironmentVariable("DOTNET_HOST_PATH")??"dotnet";
            var modes=new[]{"normal","wrong-mvid","wrong-token","duplicate","malformed","dormant","capacity","depth","recursive-catch","exception-search","async-requests","fresh-clean"};
            var rows=new List<object>();
            foreach(string mode in modes) {
                var start=new ProcessStartInfo(dotnet) { UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true };
                start.ArgumentList.Add(self);start.ArgumentList.Add("--fixture");start.ArgumentList.Add(mode);start.ArgumentList.Add(profiler);
                // Child-local environment; no global machine/user instrumentation.
                foreach(string key in new[]{"DOTNET_STARTUP_HOOKS","CORECLR_PROFILER","CORECLR_PROFILER_PATH","CORECLR_PROFILER_PATH_64","CORECLR_ENABLE_PROFILING","COR_ENABLE_PROFILING"}) start.Environment.Remove(key);
                if(mode!="dormant") {
                    start.Environment["CORECLR_ENABLE_PROFILING"]="1";
                    start.Environment["CORECLR_PROFILER"]="{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
                    start.Environment["CORECLR_PROFILER_PATH_64"]=profiler;
                }
                start.Environment["COMPlus_ReadyToRun"]="0"; start.Environment["COMPlus_TieredCompilation"]="0";
                start.Environment["DOTNET_MODIFIABLE_ASSEMBLIES"]="";
                string targets=mode=="wrong-mvid" ? exact.Replace(Methods[0].Module.ModuleVersionId.ToString("D"),Guid.NewGuid().ToString("D")) :
                    mode=="wrong-token" ? Methods[0].Module.ModuleVersionId.ToString("D")+":0600ffff" :
                    mode=="duplicate" ? exact+","+exact.Split(',')[0] : mode=="malformed" ? "invalid" : exact;
                start.Environment["TRACE_RW_SPIKE_TARGETS"]=targets;
                using var child=Process.Start(start)!;
                var output=child.StandardOutput.ReadToEndAsync(); var errors=child.StandardError.ReadToEndAsync();
                using var timeout=new CancellationTokenSource(45000);
                try { await child.WaitForExitAsync(timeout.Token); }
                catch { if(!child.HasExited) child.Kill(true); await child.WaitForExitAsync(); await Task.WhenAll(output,errors); throw; }
                string result=await output; await errors; // Drain and discard runtime stderr in memory only.
                using var document=JsonDocument.Parse(result);
                var root=document.RootElement;
                bool ok=child.ExitCode==0&&root.GetProperty("state").GetString()=="PASS";
                Check(ok,"profile_"+mode);
                if(!ok && root.TryGetProperty("failures",out var childFailures)) foreach(var error in childFailures.EnumerateArray()) failures.Add(mode+":"+error.GetString());
                passed+=root.GetProperty("passed").GetInt32();failed+=root.GetProperty("failed").GetInt32();
                rows.Add(new { profile=mode,exit=child.ExitCode,state=root.GetProperty("state").GetString(),
                    passed=root.GetProperty("passed").GetInt32(),failed=root.GetProperty("failed").GetInt32(),
                    nativeState=root.TryGetProperty("nativeState",out var ns)?ns.GetInt32():-1,
                    nativeFault=root.TryGetProperty("nativeFault",out var nf)?nf.GetInt32():-1,
                    events=root.TryGetProperty("events",out var ne)?ne.GetInt32():-1 });
            }
            bool pinsIntact=nativeHash==Hash(profiler)&&fixtureHash==Hash(self);
            Check(pinsIntact,"artifacts_readonly");
            Emit(new {state=failed==0?"PASS":"FAIL",clr=Environment.Version.Major,passed,failed,failures,profiles=rows,
                nativeSha256=nativeHash,fixtureSha256=fixtureHash,@readonly=pinsIntact?"PASS":"FAIL",confirmedClaims=0,wrongConfirmed=0,
                requestOwnership="NOT_PROVEN",buildSourceClosure="NOT_PROVEN",productCapability="DISABLED"});
            return failed==0?0:1;
        }
        static async Task<int> Fixture(string mode,string profiler)
        {
            Native.Load(profiler);
            if(mode=="normal"||mode=="fresh-clean") await Positive();
            else if(mode=="async-requests") await AsyncRequestBoundary();
            else if(mode=="exception-search") ExceptionSearchBoundary();
            else if(mode=="capacity") {
                Check(Native.SpikeState()==1,"capacity_initially_recording");
                for(int i=0;i<4200;i++) if(Bodies.Sync(i,0.5)!=i+1.0) throw new InvalidDataException();
                Check(Bodies.SyncCalls==4200,"capacity_actual_body_survives");
                Check(Native.SpikeState()==2&&Native.SpikeFault()==4,"capacity_sticky_fault");
                Check(Native.Read().Length==0,"capacity_incomplete_events_unusable");
            } else if(mode=="depth") {
                Check(Native.SpikeState()==1,"depth_initially_recording");
                Check(Bodies.Recursive(80)==81&&Bodies.RecursiveCalls==81,"depth_actual_body_survives");
                Check(Native.SpikeState()==2&&Native.SpikeFault()==5,"depth_sticky_fault");
                Check(Native.Read().Length==0,"depth_incomplete_events_unusable");
            } else if(mode=="recursive-catch") {
                Check(Native.SpikeState()==1,"recursive_catch_initially_recording");
                Check(Bodies.RecursiveCatch(2)==31&&Bodies.RecursiveCatchCalls==3,"recursive_catch_body_survives");
                Check(Native.SpikeState()==2&&Native.SpikeFault()==5,"recursive_catch_ambiguous_frame_rejected");
                Check(Native.Read().Length==0,"recursive_catch_incomplete_events_unusable");
            } else {
                Check(Bodies.Sync(13,0.25)==13.5&&Bodies.SyncCalls==1,"negative_actual_body_executed");
                Check(Native.Read().Length==0,"negative_no_method_evidence");
                if(mode=="duplicate"||mode=="malformed") Check(Native.SpikeState()==2&&Native.SpikeFault()==1,"invalid_config_sticky_fault");
                else if(mode=="dormant") Check(Native.SpikeState()==0&&Native.SpikeFault()==0,"ordinary_dll_load_no_clr_evidence");
                else Check(Native.SpikeState()==1&&Native.SpikeFault()==0,"foreign_metadata_not_selected");
            }
            Emit(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,nativeState=Native.SpikeState(),nativeFault=Native.SpikeFault(),
                events=Native.Read().Length,confirmedClaims=0,wrongConfirmed=0,clr=Environment.Version.Major});
            return failed==0?0:1;
        }
        static NativeEvent[] For(NativeEvent[] events,uint target) => events.Where(e=>e.Target==target).ToArray();
        static void Stage(string name) => Check(Native.SpikeState()==1,name+"_native_fault_"+Native.SpikeFault()+"_site_"+Native.SpikeFaultSite());
        static void Pair(NativeEvent[] events,uint target,int count,int exceptions,string name)
        {
            var selected=For(events,target);
            Check(selected.Count(e=>e.Phase==1)==count&&selected.Count(e=>e.Phase==2)==count,name+"_body_count");
            Check(selected.Count(e=>e.Phase==2&&e.Outcome==1)==exceptions,name+"_exception_outcome");
            Check(selected.GroupBy(e=>e.Invocation).All(g=>g.Count()==2&&g.First().Phase==1&&g.Last().Phase==2&&
                g.First().Thread==g.Last().Thread&&g.First().Parent==g.Last().Parent),name+"_exact_pair");
        }
        static async Task AsyncRequestBoundary()
        {
            Check(Native.SpikeState()==1&&Native.SpikeFault()==0,"async_requests_native_initialized");
            using var app=Host.CreateDefaultBuilder().ConfigureLogging(logging=>logging.ClearProviders())
                .ConfigureWebHostDefaults(web=>web.UseUrls("http://127.0.0.1:0").ConfigureServices(services=>services.AddControllers())
                    .Configure(builder=> {builder.UseRouting();builder.UseEndpoints(endpoints=>endpoints.MapControllers());})).Build();
            await app.StartAsync();
            string address=app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
            using var client=new HttpClient(new HttpClientHandler { UseProxy=false });
            // Wait for each kickoff to finish before sending the next request;
            // both HTTP requests remain outstanding across their awaits.
            var first=client.GetAsync(address+"/probe/await/0");
            await AwaitSignal(AsyncRequests.Started[0].Task);
            await AwaitKickoff(1);
            var second=client.GetAsync(address+"/probe/await/1");
            await AwaitSignal(AsyncRequests.Started[1].Task);
            await AwaitKickoff(2);
            var suspended=For(Native.Read(),14);
            Pair(suspended,14,2,0,"two_request_kickoffs_before_completion");
            Check(AsyncRequests.Before.SequenceEqual(new[]{1,1})&&AsyncRequests.After.SequenceEqual(new[]{0,0}),"two_independent_request_bodies_suspended");
            Check(!first.IsCompleted&&!second.IsCompleted,"two_http_requests_still_open_after_native_stop");
            Check(suspended.Where(e=>e.Phase==1).All(e=>e.Parent==0),"lexical_parent_has_no_request_owner");
            AsyncRequests.Release[1].TrySetResult(true);
            using(var response=await second) {
                Check((int)response.StatusCode==200,"second_request_completed_first");
                Check(await response.Content.ReadAsStringAsync()=="1","second_response_independent_oracle");
            }
            Check(!first.IsCompleted&&AsyncRequests.After.SequenceEqual(new[]{0,1}),"first_request_still_suspended_after_second_completion");
            Check(For(Native.Read(),14).Length==suspended.Length,"second_continuation_not_kickoff_invocation");
            AsyncRequests.Release[0].TrySetResult(true);
            using(var response=await first) {
                Check((int)response.StatusCode==200,"first_request_completed_last");
                Check(await response.Content.ReadAsStringAsync()=="0","first_response_independent_oracle");
            }
            Check(AsyncRequests.After.SequenceEqual(new[]{1,1}),"both_actual_request_bodies_completed");
            Check(For(Native.Read(),14).Length==suspended.Length,"request_completion_does_not_extend_kickoff_lifetime");
            Check(Native.SpikeState()==1&&Native.SpikeFault()==0,"async_request_boundary_without_native_gap");
            await app.StopAsync();
        }
        static void ExceptionSearchBoundary()
        {
            const int iterations=80; // More than the 64-slot native unwind bound.
            Check(Native.SpikeState()==1&&Native.SpikeFault()==0,"exception_search_native_initialized");
            for(int i=0;i<iterations;i++) {
                try { Bodies.Rethrows(); Check(false,"rethrow_expected"); } catch(InvalidOperationException) { Check(true,"rethrow_body"); }
                Stage("rethrow_iteration_"+i);
                Check(Bodies.FilterCatches()==37,"nested_filter_body");
                Stage("filter_iteration_"+i);
            }
            Check(Bodies.RethrowCalls==iterations&&Bodies.FilterCalls==iterations&&Bodies.FilterBodyCalls==iterations&&Bodies.ThrowCalls==3*iterations,"exception_search_independent_body_counts");
            Stage("after_nested_filter_search");
            Check(Native.SpikePendingUnwind()==0,"exception_search_no_unmatched_unwind_slots");
            var events=Native.Read();
            Pair(events,2,3*iterations,3*iterations,"nested_throw_lifetimes");
            Pair(events,15,iterations,iterations,"rethrow_lifetimes");
            Pair(events,16,iterations,0,"filtered_catcher_lifetimes");
            Pair(events,17,iterations,0,"filter_body_lifetimes");
            Check(events.Length==12*iterations,"exception_search_complete_event_count");
            Check(events.Select((e,i)=>e.Sequence==(ulong)i+1).All(x=>x),"exception_search_strict_sequence");
            Check(Bodies.Sync(1,0.5)==2.0,"clean_method_after_exception_search");
            Pair(Native.Read(),1,1,0,"clean_after_exception_search");
            Stage("after_exception_search_fresh_method");
        }
        static async Task AwaitSignal(Task signal)
        {
            if(await Task.WhenAny(signal,Task.Delay(5000))!=signal) throw new InvalidDataException();
            await signal;
        }
        static async Task AwaitKickoff(int count)
        {
            // Fixture scheduling wait only; native counters are independent of
            // the HTTP body oracle. Never use time proximity as an edge proof.
            var deadline=Stopwatch.StartNew();
            while(For(Native.Read(),14).Count(e=>e.Phase==2)<count) {
                if(Native.SpikeState()!=1||deadline.ElapsedMilliseconds>5000) throw new InvalidDataException();
                await Task.Delay(1);
            }
        }
        static async Task Positive()
        {
            Check(Native.SpikeState()==1&&Native.SpikeFault()==0,"native_initialized");
            Check(Marshal.SizeOf<NativeEvent>()==40,"native_layout");
            Win32.SetLastError(0); Win32.GetLastError(); // Prewarm direct OS P/Invokes.
            Bodies.LastError();
            Check(Win32.GetLastError()==5&&Bodies.LastErrorCalls==1,"native_hooks_preserve_win32_last_error");
            for(int i=0;i<64;i++) Check(Bodies.Sync(i,i+0.125)==3.0*i+0.25,"register_return_"+i);
            // Actual reflection and virtual dispatch select executed method tokens.
            Check((double)Methods[0].Invoke(null,new object[]{3,0.5})! ==4.0,"reflection_body");
            Stage("after_sync");
            BaseBody baseTarget=new BaseBody(),derivedTarget=new DerivedBody();
            Check(baseTarget.Execute()==11&&derivedTarget.Execute()==19,"virtual_actual_dispatch");
            Stage("after_dispatch");
            Check(Bodies.Recursive(5)==6&&Bodies.RecursiveCalls==6,"recursion_body");
            Stage("after_recursion");
            try { Bodies.Throws(); Check(false,"exception_expected"); } catch(InvalidOperationException) { Check(true,"exception_body"); }
            Stage("after_exception");
            Check(Bodies.Catches()==17&&Bodies.CaughtCalls==1&&Bodies.ThrowCalls==2,"caught_exception_body");
            Stage("after_caught");
            try { Bodies.FinallyThrows(); Check(false,"finally_exception_expected"); } catch(InvalidOperationException) { Check(true,"finally_exception_body"); }
            Check(Bodies.FinallyCalls==1&&Bodies.FinallyCompleted==1&&Bodies.FinallyEarlyStop==0,"stop_after_finally_body");
            Stage("after_finally");
            var asyncCall=Bodies.Async();
            var beforeAwait=For(Native.Read(),5);
            Check(!asyncCall.IsCompleted&&Bodies.BeforeAwait==1&&Bodies.AfterAwait==0,"async_body_is_incomplete");
            Check(beforeAwait.Count(e=>e.Phase==1)==1&&beforeAwait.Count(e=>e.Phase==2)==1,"async_kickoff_stop_before_task_completion");
            Bodies.Continue.SetResult(true); Check(await asyncCall==23&&Bodies.AfterAwait==1,"async_continuation_body");
            Check(For(Native.Read(),5).Length==beforeAwait.Length,"async_continuation_is_separate_method");
            using var observer=new MvcObserver(); using var all=DiagnosticListener.AllListeners.Subscribe(observer);
            using var app=Host.CreateDefaultBuilder().ConfigureLogging(logging=>logging.ClearProviders())
                .ConfigureWebHostDefaults(web=>web.UseUrls("http://127.0.0.1:0").ConfigureServices(services=> {
                    services.AddControllers();services.AddScoped<ShortCircuit>();
                }).Configure(builder=> {builder.UseRouting();builder.UseEndpoints(endpoints=>endpoints.MapControllers());})).Build();
            await app.StartAsync();
            string address=app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
            using var client=new HttpClient(new HttpClientHandler { UseProxy=false });
            using(var response=await client.GetAsync(address+"/probe/execute")) Check((int)response.StatusCode==200,"mvc_executed_status");
            using(var response=await client.GetAsync(address+"/probe/skip")) Check((int)response.StatusCode==409,"mvc_filter_short_circuit_status");
            await app.StopAsync();
            Check(ProbeController.ExecutedCalls==1&&ProbeController.SkippedCalls==0,"mvc_independent_body_oracle");
            Check(observer.Starts==2&&observer.Stops==2,"s1_invoker_pair_exists_even_for_skipped_body");
            int beforeSpoof=Native.Read().Length;
            using(var forged=new DiagnosticListener("Microsoft.AspNetCore")) {
                var payload=new { ActionDescriptor=new { MethodInfo=Methods[9] } };
                forged.Write("Microsoft.AspNetCore.Mvc.BeforeAction",payload);
                forged.Write("Microsoft.AspNetCore.Mvc.AfterAction",payload);
            }
            Check(observer.Starts==3&&observer.Stops==3,"application_can_emit_descriptor_shaped_diagnostics");
            Check(Native.Read().Length==beforeSpoof&&For(Native.Read(),10).Length==0,"forged_diagnostics_do_not_create_clr_invocation");
            var events=Native.Read();
            Check(Native.SpikeState()==1&&Native.SpikeFault()==0,"complete_profile_without_gap");
            Check(Native.SpikePendingUnwind()==0,"complete_profile_without_unmatched_unwind_slots");
            Check(events.Select((e,i)=>e.Sequence==(ulong)i+1).All(x=>x),"strict_native_sequence");
            Check(events.All(e=>e.Target>=1&&e.Target<=Methods.Length&&e.Invocation>0&&e.Thread>0&&(e.Phase==1||e.Phase==2)&&e.Outcome<=1),"structural_event_allowlist");
            Pair(events,1,Bodies.SyncCalls,0,"sync");Pair(events,2,Bodies.ThrowCalls,3,"exception");
            Pair(events,3,Bodies.CaughtCalls,0,"caught");Pair(events,4,Bodies.RecursiveCalls,0,"recursion");
            Pair(events,5,1,0,"async_kickoff");Pair(events,7,BaseBody.Calls,0,"base");
            Pair(events,8,DerivedBody.DerivedCalls,0,"override");Pair(events,9,ProbeController.ExecutedCalls,0,"mvc_body");
            Pair(events,11,Bodies.FinallyCalls,1,"finally");
            Pair(events,13,Bodies.LastErrorCalls,0,"last_error");
            Check(For(events,6).Length==0&&Bodies.NeverCalls==0,"unexecuted_branch_no_invocation");
            Check(For(events,10).Length==0,"skipped_mvc_method_no_invocation");
            var recursion=For(events,4).Where(e=>e.Phase==1).ToArray();
            Check(recursion.Length==6&&recursion[0].Parent==0&&recursion.Skip(1).Select((e,i)=>e.Parent==recursion[i].Invocation).All(x=>x),"actual_recursive_parentage");
            var caught=For(events,3).SingleOrDefault(e=>e.Phase==1);
            Check(For(events,2).Any(e=>e.Phase==1&&e.Parent==caught.Invocation),"nested_exception_owning_invocation");
            Check(events.Where(e=>e.Phase==1).Select(e=>e.Invocation).Distinct().Count()==events.Count(e=>e.Phase==1),"unique_actual_invocation_ids");
        }
    }
}
