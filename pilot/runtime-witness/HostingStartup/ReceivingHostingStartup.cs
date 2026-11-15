using System.Reflection;
using System.Runtime.CompilerServices;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.AspNetCore.Server.Kestrel.Transport.Sockets;
using Trace.ReceivingRequestSpike;
using Trace.RuntimeWitness.Hosting;

namespace Trace.RuntimeWitness.Hosting;

internal sealed record HostMethodSubject(ulong Request,ulong Connection,uint Ordinal,ulong Invocation,
    Guid Mvid,int MethodToken,uint Outcome);
internal sealed record HostRead(string State,string Code,int Requests,HostMethodSubject[] Methods,int ConfirmedClaims=0);

internal static partial class ReceivingHost
{
    static NativeParserAuthority? authority;
    static ReceivingRequestRuntime? runtime;
    static bool installed,started;
    static readonly HashSet<uint> targets=[];
    internal static void Install(IServiceCollection services)
    {
        lock(Sync) {
            if(closed||!initialized)return;
            if(installed) {Reject("TRACE_STOPPED_RW_S2_HOST_REPLAY");return;}
            var expectedServer=NativeParserAuthority.Protocol.Assembly.GetTypes().Single(t=>t.Name=="KestrelServerImpl");
            var servers=services.Where(s=>s.ServiceType==typeof(IServer)).ToArray();
            // Inspect the final framework server/transport registrations. A
            // foreign/custom host is left alone and receives no native authority.
            if(servers.Length!=1||(servers[0].Lifetime!=ServiceLifetime.Singleton||
                (servers[0].ImplementationType??servers[0].ImplementationInstance?.GetType())!=expectedServer)) {
                Reject("UNVERIFIED_RW_S2_HOST_SERVER_PROFILE");return;
            }
            var transports=services.Where(s=>s.ServiceType==typeof(IConnectionListenerFactory)).ToArray();
            var socketType=typeof(Microsoft.AspNetCore.Server.Kestrel.Transport.Sockets.SocketTransportFactory);
            var socketTransports=transports.Where(s=>(s.ImplementationType??s.ImplementationInstance?.GetType())==socketType).ToArray();
            // Windows defaults also register the framework named-pipe listener.
            // Preserve that registration; its requests receive no TCP evidence.
            bool knownOthers=transports.Except(socketTransports).All(s=>
                (s.ImplementationType??s.ImplementationInstance?.GetType())?.Assembly.GetName().Name=="Microsoft.AspNetCore.Server.Kestrel.Transport.NamedPipes");
            if(socketTransports.Length!=1||!knownOthers) {
                Reject("UNVERIFIED_RW_S2_HOST_TRANSPORT_PROFILE");return;
            }
            var launch=(Environment.GetEnvironmentVariable("TRACE_RW_SPIKE_TARGETS")??"").Split(',');
            if(launch.Length is <2 or >64||launch[0]!=NativeParserAuthority.Parser.Module.ModuleVersionId.ToString("D")+":"+NativeParserAuthority.Parser.MetadataToken.ToString("x8")||
                launch.Distinct(StringComparer.Ordinal).Count()!=launch.Length) {Reject("UNVERIFIED_RW_S2_HOST_TARGET_PROFILE");return;}
            try {
                authority=new NativeParserAuthority(native);
                if(!authority.Live()) {Reject("UNVERIFIED_RW_S2_HOST_NATIVE_CAPABILITY");return;}
                for(uint index=2;index<=launch.Length;index++)targets.Add(index);
                var descriptor=servers[0];
                services.Remove(descriptor);services.Remove(socketTransports[0]);
                services.AddSingleton<ReceivingRequestRuntime>(provider=> {
                    lock(Sync) {
                        if(closed||runtime!=null)throw new InvalidOperationException("RW_S2_HOST_RUNTIME_REPLAY");
                        return runtime=new ReceivingRequestRuntime(authority,provider.GetRequiredService<ILoggerFactory>(),
                            options:provider.GetRequiredService<IOptions<SocketTransportOptions>>());
                    }
                });
                services.AddSingleton<IConnectionListenerFactory>(p=>p.GetRequiredService<ReceivingRequestRuntime>().TransportFactory);
                services.AddSingleton<IServer>(p=>new Server((IServer)(descriptor.ImplementationInstance??
                    descriptor.ImplementationFactory?.Invoke(p)??ActivatorUtilities.CreateInstance(p,descriptor.ImplementationType!)),p.GetRequiredService<ReceivingRequestRuntime>()));
                installed=true;code="RW_S2_HOST_RECEIVER_INSTALLED";
            } catch {Reject("UNVERIFIED_RW_S2_HOST_NATIVE_CAPABILITY");}
        }
    }
    // In-process host read only; no serialized receipt, public event ingestion or
    // enable function. These observations still need root/process/source admission.
    internal static HostRead Read()
    {
        lock(Sync) {
            if(closed||runtime==null||authority==null||!started||!authority.Live())
                return new("UNVERIFIED",closed?code:"UNVERIFIED_RW_S2_HOST_NOT_READY",0,[]);
            var requests=runtime.Snapshot();var methods=new List<HostMethodSubject>();
            foreach(var pair in runtime.MethodOccurrences(targets)) {
                var request=requests.SingleOrDefault(r=>r.Request==pair.Request);
                var action=runtime.ActionFor(pair.Request);
                // Async kickoff has a physical return before its logical body
                // finishes. This initial profile promises complete sync calls.
                if(action==null||!ReceivingRequestRuntime.IsSynchronousAction(action)||!runtime.NativeMethodMatches(pair.Target,action)||
                    request.State!=ReceiveState.Completed)continue;
                methods.Add(new(pair.Request,request.Connection,request.Ordinal,pair.Invocation,
                    action.Module.ModuleVersionId,action.MetadataToken,pair.Outcome));
            }
            return new("OBSERVED","RW_S2_HOST_NATIVE_RECEIVING_OBSERVED",requests.Count(r=>r.State==ReceiveState.Completed),methods.ToArray());
        }
    }
    sealed class Server(IServer inner,ReceivingRequestRuntime receiver):IServer
    {
        public IFeatureCollection Features=>inner.Features;
        public async Task StartAsync<T>(IHttpApplication<T> application,CancellationToken token) where T:notnull
        {
            var wrapped=receiver.Wrap(application);
            await inner.StartAsync(wrapped,token);
            lock(Sync) {if(!closed)started=true;}
        }
        public async Task StopAsync(CancellationToken token) {try {await inner.StopAsync(token);}finally {Close();}}
        public void Dispose(){Close();inner.Dispose();}
    }
}
