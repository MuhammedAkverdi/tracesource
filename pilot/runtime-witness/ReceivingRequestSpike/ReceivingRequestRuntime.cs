using System.Net;
using System.Net.Sockets;
using System.IO.Pipelines;
using System.Reflection;
using System.Runtime.CompilerServices;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Connections.Features;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Server.Kestrel.Transport.Sockets;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Trace.ReceivingRequestSpike;

internal enum ReceiveState { Open, Processing, Completed, Invalid }
internal readonly record struct ReceiveRecord(ulong Request,ulong Connection,uint Ordinal,ReceiveState State,uint Outcome);
internal readonly record struct MethodOccurrence(ulong Request,ulong Invocation,uint Target,uint Outcome);
internal readonly record struct ReceivingSubject(ReceiveRecord Request,MethodInfo? Action,bool Replayed);

// Opt-in research producer. It owns a real local SocketTransportFactory and an
// IHttpApplication adapter. This is not a product/S1/build/source certificate.
internal sealed class ReceivingRequestRuntime : IDisposable
{
    sealed class Accepted
    {
        internal required ConnectionContext Context;
        internal required object Transport;
        internal required Socket Socket;
        internal required ulong Id;
        internal uint Ordinal;
        internal ReceivingResponseCompletion? Output;
        internal CancellationTokenSource? CloseNotification;
        internal CancellationTokenRegistration CloseRegistration;
        internal bool Closed;
    }
    sealed class Request
    {
        internal required object Context;
        internal required object Features;
        internal required Accepted Accepted;
        internal required ulong Id;
        internal required uint Ordinal;
        internal HttpContext? Http;
        internal ulong NativeRoot;
        internal ulong CompletionSequence;
        internal NativeParserAuthority.CompletionWindow[] InlineCompletions=[];
        internal ReceiveState State;
        internal uint Outcome;
        internal uint FaultFlags;
        internal ReceivingResponseCompletion.Receipt? ResponseSeal;
        internal ReceivingResponseCompletion.Receipt? BeforeCloseCompletion;
        internal uint ResponseSealObservation;
        internal string? Trace,Parent;
        internal string? HttpMethod;
        internal MethodInfo? Action;
        internal bool IdentityReplayed;
        internal bool ApplicationReturned;
        internal PeerCapture? Peer;
        internal PeerSeal? SealedPeer;
    }
    // The accepted transport is sampled only while this native parser request
    // is Processing. Its immutable history is committed at DisposeContext,
    // never fabricated from a claim-time endpoint/PID lookup.
    sealed record PeerCapture(ulong Request,ulong Connection,uint Ordinal,ulong NativeRoot,
        string? Trace,string? Parent,TcpProcessPeer Peer);
    sealed record PeerSeal(PeerCapture Capture,ReceiveRecord Completion);
    readonly object sync=new();
    readonly NativeParserAuthority authority;
    readonly Dictionary<Socket,Accepted> accepted=new(ReferenceEqualityComparer.Instance);
    readonly Dictionary<object,Request> active=new(ReferenceEqualityComparer.Instance);
    readonly List<Request> retained=[];
    readonly SocketTransportFactory sockets;
    readonly SocketTransportOptions socketOptions;
    readonly int capacity;
    ulong connectionId,requestId;
    bool disposed;
    readonly Type http1=NativeParserAuthority.Protocol.Assembly.GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.Http1Connection",true)!;
    readonly FieldInfo contextField=NativeParserAuthority.Protocol.GetField("_context",BindingFlags.NonPublic|BindingFlags.Instance)!;
    readonly FieldInfo? abortedField=NativeParserAuthority.Protocol.GetField("_connectionAborted",BindingFlags.NonPublic|BindingFlags.Instance);
    readonly FieldInfo? abortLockField=NativeParserAuthority.Protocol.GetField("_abortLock",BindingFlags.NonPublic|BindingFlags.Instance);
    internal ReceivingRequestRuntime(NativeParserAuthority authority,ILoggerFactory logging,int capacity=256,
        IOptions<SocketTransportOptions>? options=null)
    {
        this.authority=authority;this.capacity=capacity;
        // Do not wrap an application-selected transport factory or socket hook.
        socketOptions=(options??Options.Create(new SocketTransportOptions())).Value;
        sockets=new SocketTransportFactory(Options.Create(socketOptions),logging);
    }
    internal IConnectionListenerFactory TransportFactory => new Factory(this);
    internal IHttpApplication<T> Wrap<T>(IHttpApplication<T> application) where T:notnull
    {
        if(application.GetType()!=NativeParserAuthority.HostingApplication||typeof(T)!=NativeParserAuthority.HostingContext)
            throw new InvalidOperationException("HOSTING_APPLICATION_PROFILE_UNSUPPORTED");
        return new Application<T>(this,application);
    }
    sealed class Factory(ReceivingRequestRuntime owner):IConnectionListenerFactory,IConnectionListenerFactorySelector
    {
        public bool CanBind(EndPoint endpoint)=>owner.sockets.CanBind(endpoint);
        public async ValueTask<IConnectionListener> BindAsync(EndPoint endpoint,CancellationToken token=default)
        {
            // Keep ordinary Kestrel binding/options behavior. Unsupported
            // listeners run normally, without entries in the evidence ledger.
            bool supported=endpoint is IPEndPoint ip&&IPAddress.IsLoopback(ip.Address)&&
                owner.socketOptions.CreateBoundListenSocket==new SocketTransportOptions().CreateBoundListenSocket;
            var listener=await owner.sockets.BindAsync(endpoint,token);
            return supported?new Listener(owner,listener):listener;
        }
    }
    internal static bool IsSynchronousAction(MethodInfo method)
    {
        var result=method.ReturnType;
        return method.GetCustomAttribute<AsyncStateMachineAttribute>()==null&&
            !typeof(Task).IsAssignableFrom(result)&&result!=typeof(ValueTask)&&
            !(result.IsGenericType&&result.GetGenericTypeDefinition()==typeof(ValueTask<>))&&
            !result.GetMethods(BindingFlags.Public|BindingFlags.Instance).Any(m=>m.Name=="GetAwaiter"&&m.GetParameters().Length==0);
    }
    sealed class Listener(ReceivingRequestRuntime owner,IConnectionListener inner):IConnectionListener
    {
        public EndPoint EndPoint=>inner.EndPoint;
        public async ValueTask<ConnectionContext?> AcceptAsync(CancellationToken token=default)
        {
            var connection=await inner.AcceptAsync(token);
            if(connection!=null)owner.Accept(connection);
            return connection;
        }
        public ValueTask UnbindAsync(CancellationToken token=default)=>inner.UnbindAsync(token);
        public ValueTask DisposeAsync()=>inner.DisposeAsync();
    }
    void Accept(ConnectionContext connection)
    {
        // The field is the actual runtime SocketConnection backing socket, not
        // the mutable IConnectionSocketFeature implementation's declaration.
        var expected=typeof(SocketTransportFactory).Assembly.GetType("Microsoft.AspNetCore.Server.Kestrel.Transport.Sockets.Internal.SocketConnection",true)!;
        if(connection.GetType()!=expected)return;
        var socket=expected.GetField("_socket",BindingFlags.NonPublic|BindingFlags.Instance)!.GetValue(connection) as Socket;
        if(socket==null||!SocketLive(socket))return;
        lock(sync) {
            if(disposed||accepted.Count>=capacity||accepted.ContainsKey(socket))return;
            var origin=new Accepted {Context=connection,Transport=connection.Transport,Socket=socket,Id=++connectionId};
            var output=new ReceivingResponseCompletion(connection.Transport.Output,()=>OutputOwner(origin));
            connection.Transport=new OutputPipe(connection.Transport.Input,output);
            origin.Transport=connection.Transport;origin.Output=output;
            accepted.Add(socket,origin);
            ObserveConnectionClose(origin,expected);
        }
    }
    void ObserveConnectionClose(Accepted origin,Type socketType)
    {
        // Observe the actual SocketConnection's private source, before its
        // cancellation is forwarded to Kestrel's OnConnectionClosed/Abort.
        // A feature-selected token cannot supply this ordering boundary.
        CancellationToken original=origin.Context.ConnectionClosed;
        try {
            var source=socketType.GetField("_connectionClosedTokenSource",BindingFlags.NonPublic|BindingFlags.Instance)
                ?.GetValue(origin.Context) as CancellationTokenSource;
            if(source==null||origin.Context.ConnectionClosed!=source.Token)return;
            var forwarded=new CancellationTokenSource();
            origin.CloseNotification=forwarded;
            origin.Context.ConnectionClosed=forwarded.Token;
            origin.CloseRegistration=source.Token.UnsafeRegister(_=> {
                try {BeforeConnectionClose(origin);}
                finally {forwarded.Cancel();}
            },null);
        } catch {
            origin.Context.ConnectionClosed=original;
            origin.CloseRegistration.Dispose();origin.CloseNotification?.Dispose();origin.CloseNotification=null;
            // Unsupported lifecycle cannot provide a pre-abort completion.
        }
    }
    void BeforeConnectionClose(Accepted origin)
    {
        lock(sync) {
            origin.Closed=true;
            if(disposed||!authority.Live()||!ReferenceEquals(origin.Context.Transport,origin.Transport))return;
            var rows=active.Values.Where(r=>r.Accepted==origin&&r.Ordinal==origin.Ordinal&&r.State==ReceiveState.Processing).ToArray();
            if(rows.Length!=1)return;
            var request=rows[0];var receipt=origin.Output?.Read(request.Id);
            if(receipt==null||request.Outcome!=0)return;
            try {
                var gate=abortLockField?.GetValue(request.Features);
                if(gate==null)return;
                lock(gate) {
                    // Completed native protocol, exact framing, stable successful
                    // socket flush, and no earlier native abort. This candidate
                    // still needs the real native OnCompleted caller below.
                    if(abortedField?.GetValue(request.Features) is false&&ResponseFramingComplete(request,receipt.Value)&&
                        origin.Output?.Read(request.Id)==receipt)request.BeforeCloseCompletion=receipt;
                }
            } catch { /* Missing/version-changed native fields fail closed. */ }
        }
    }
    sealed class OutputPipe(PipeReader input,PipeWriter output):IDuplexPipe
    {
        public PipeReader Input=>input;
        public PipeWriter Output=>output;
    }
    ulong OutputOwner(Accepted origin)
    {
        lock(sync) {
            var current=active.Values.Where(r=>r.Accepted==origin&&r.State==ReceiveState.Processing&&r.Ordinal==origin.Ordinal).ToArray();
            return !disposed&&current.Length==1?current[0].Id:0;
        }
    }
    static bool SocketLive(Socket socket)
    {
        try {
            // Endpoints are read from the local OS and never retained/exported.
            return !socket.SafeHandle.IsClosed&&!socket.SafeHandle.IsInvalid&&socket.SocketType==SocketType.Stream&&
                socket.ProtocolType==ProtocolType.Tcp&&socket.RemoteEndPoint is IPEndPoint remote&&IPAddress.IsLoopback(remote.Address)&&
                socket.LocalEndPoint is IPEndPoint local&&IPAddress.IsLoopback(local.Address);
        } catch { return false; }
    }
    Accepted? Origin(IFeatureCollection features)
    {
        if(features.GetType().Assembly!=http1.Assembly||!http1.IsAssignableFrom(features.GetType()))return null; // HTTP2/custom server unsupported.
        var parserContext=contextField.GetValue(features);
        if(parserContext==null)return null;
        var flags=BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public;
        var connections=(parserContext.GetType().GetProperty("ConnectionFeatures",flags)?.GetValue(parserContext)??
            parserContext.GetType().GetField("ConnectionFeatures",flags)?.GetValue(parserContext)) as IFeatureCollection;
        var transport=parserContext.GetType().GetProperty("Transport",flags)?.GetValue(parserContext)??
            parserContext.GetType().GetField("Transport",flags)?.GetValue(parserContext);
        var socket=connections?.Get<IConnectionSocketFeature>()?.Socket;
        if(socket==null||!accepted.TryGetValue(socket,out var origin)||!ReferenceEquals(connections,origin.Context.Features)||
            !ReferenceEquals(transport,origin.Transport)||!ReferenceEquals(origin.Context.Transport,origin.Transport)||
            origin.Context.ConnectionClosed.IsCancellationRequested||!SocketLive(origin.Socket))return null;
        return origin;
    }
    void Created(object context,IFeatureCollection features,bool native,ulong root)
    {
        lock(sync) {
            if(!native||disposed||active.ContainsKey(context))return;
            var http=context.GetType().GetProperty("HttpContext")?.GetValue(context) as HttpContext;
            if(http==null||!ReferenceEquals(http.Features,features))return;
            var identity=IncomingIdentity(http);
            var origin=Origin(features);
            if(retained.Count>=capacity||origin==null) {
                // An overflowed request must not hide a replay of an already
                // retained identity. Bounded tombstones live on those entries;
                // unrelated completed identities and physical facts survive.
                if(identity.Trace!=null)foreach(var prior in retained.Where(r=>r.Trace==identity.Trace&&r.Parent==identity.Parent))prior.IdentityReplayed=true;
                return;
            }
            var request=new Request {Context=context,Features=features,Accepted=origin,Id=++requestId,Ordinal=++origin.Ordinal,Http=http,State=ReceiveState.Open,NativeRoot=root};
            // Capture the parser's method before application middleware runs.
            // A replaced HttpContext request feature cannot supply this identity.
            if(features is IHttpRequestFeature parsed&&ReferenceEquals(features.Get<IHttpRequestFeature>(),features))
                request.HttpMethod=parsed.Method;
            request.Trace=identity.Trace;request.Parent=identity.Parent;
            active.Add(context,request);retained.Add(request);
        }
    }
    bool Enter(object context,bool native,ulong root)
    {
        lock(sync) {
            if(!active.TryGetValue(context,out var request))return false;
            if(!native||disposed||request.State!=ReceiveState.Open||request.NativeRoot!=root||Origin((IFeatureCollection)request.Features)!=request.Accepted) {
                request.State=ReceiveState.Invalid;return false;
            }
            request.State=ReceiveState.Processing;
            var peer=TcpProcessOwnership.Read(request.Accepted.Socket);
            if(peer!=null&&!RetirementFault(context,null)&&authority.Live()&&
                Origin((IFeatureCollection)request.Features)==request.Accepted)
                request.Peer=new(request.Id,request.Accepted.Id,request.Ordinal,root,request.Trace,request.Parent,peer.Value);
            return true;
        }
    }
    void Leave(object context,bool successful)
    {
        lock(sync) {
            if(active.TryGetValue(context,out var request)) {
                request.ApplicationReturned=true;
                if(request.State!=ReceiveState.Processing)request.State=ReceiveState.Invalid;
                else {
                    request.Outcome=successful?0u:1u; // Known fault is execution, not a gap.
                    // Seal the native observation window at application
                    // completion. A detached Task completing later cannot
                    // retroactively close this receiving occurrence.
                    var window=authority.CaptureCompletionWindow();
                    request.CompletionSequence=window.Sequence;
                    request.InlineCompletions=window.Frames.Where(f=>f.Root==request.NativeRoot).ToArray();
                    if(!successful)request.FaultFlags|=1;
                    request.Action=request.Http?.GetEndpoint()?.Metadata.GetMetadata<ControllerActionDescriptor>()?.MethodInfo;
                    // Register on the owned protocol after application callbacks,
                    // so this observer is first in Kestrel's LIFO completion stack.
                    // A mutable application-selected response feature is bypassed.
                    try {
                        NativeParserAuthority.Protocol.GetMethod("OnCompleted",BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic)?
                            .Invoke(request.Features,[new Func<object,Task>(SealResponse),request]);
                    } catch { /* An unsupported observer keeps the old fault semantics. */ }
                }
            }
        }
    }
    [MethodImpl(MethodImplOptions.NoInlining)]
    Task SealResponse(object state)
    {
        bool native=authority.CaptureResponseCompleted();
        lock(sync) {
            if(state is Request observed)observed.ResponseSealObservation=native?1u:0u;
            if(state is not Request request||!native||disposed||request.State!=ReceiveState.Processing||
                !active.TryGetValue(request.Context,out var current)||current!=request||request.Outcome!=0||
                request.Ordinal!=request.Accepted.Ordinal||request.ResponseSeal!=null)return Task.CompletedTask;
            var receipt=request.Accepted.Output?.Read(request.Id);
            if(receipt==null)return Task.CompletedTask;
            request.ResponseSealObservation|=2;
            try {
                var gate=abortLockField?.GetValue(request.Features);
                if(gate==null)return Task.CompletedTask;
                lock(gate) {
                    if(abortedField?.GetValue(request.Features) is false)request.ResponseSealObservation|=4;
                    if(ResponseFramingComplete(request,receipt.Value))request.ResponseSealObservation|=8;
                    bool beforeClose=request.BeforeCloseCompletion==receipt;
                    if(beforeClose)request.ResponseSealObservation|=16;
                    bool frameCurrent=!request.Accepted.Closed&&abortedField?.GetValue(request.Features) is false&&
                        ResponseFramingComplete(request,receipt.Value);
                    if((frameCurrent||beforeClose)&&authority.Live()&&
                        request.Accepted.Output?.Read(request.Id)==receipt)
                        request.ResponseSeal=receipt;
                }
            } catch { /* Unsupported runtime/field state supplies no seal. */ }
        }
        return Task.CompletedTask;
    }
    static bool ResponseFramingComplete(Request request,ReceivingResponseCompletion.Receipt receipt)
    {
        const BindingFlags flags=BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic;
        var protocol=NativeParserAuthority.Protocol;
        if(protocol.GetProperty("HasResponseCompleted",flags)?.GetValue(request.Features) is not true||
            protocol.GetField("_applicationException",flags)?.GetValue(request.Features)!=null||
            protocol.GetField("_requestRejectedException",flags)?.GetValue(request.Features)!=null)return false;
        var output=protocol.GetProperty("Output",flags)?.GetValue(request.Features);
        var expected=protocol.Assembly.GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.Http1OutputProducer");
        if(output==null||output.GetType()!=expected||
            expected.GetField("_writeStreamSuffixCalled",flags)?.GetValue(output) is not true||
            expected.GetField("_aborted",flags)?.GetValue(output) is not false||
            expected.GetField("_unflushedBytes",flags)?.GetValue(output) is not 0L)return false;
        if(protocol.GetField("_autoChunk",flags)?.GetValue(request.Features) is true)
            return receipt.TerminalChunk;
        var headers=protocol.GetProperty("HttpResponseHeaders",flags)?.GetValue(request.Features);
        var length=headers?.GetType().GetProperty("ContentLength",flags)?.GetValue(headers);
        return length is long count&&count>=0&&
            protocol.GetField("_responseBytesWritten",flags)?.GetValue(request.Features) is long written&&written==count;
    }
    bool RetirementFault(object context,Exception? exception,uint phase=0)
    {
        lock(sync) {
            if(!active.TryGetValue(context,out var request))return true;
            bool Fault(uint reason) {if(phase!=0)request.FaultFlags|=reason<<(phase==1?1:5);return true;}
            // Read the owned Kestrel protocol, never mutable HttpContext's
            // RequestAborted token or an application-selected lifetime feature.
            // A missing/version-changed runtime field cannot mean success.
            if(exception!=null)return Fault(1);
            if(abortedField?.FieldType!=typeof(bool)||abortLockField?.FieldType!=typeof(object))return Fault(2);
            try {
                var gate=abortLockField.GetValue(request.Features);
                if(gate==null)return Fault(2);
                lock(gate) return !request.Accepted.Closed&&abortedField.GetValue(request.Features) is false?false:
                    request.ResponseSeal is { } seal&&request.Accepted.Output?.Read(request.Id)==seal?false:Fault(4);
            } catch { return Fault(8); }
        }
    }
    void Retire(object context,bool native,bool fault)
    {
        lock(sync) {
            if(!active.Remove(context,out var request))return;
            if(fault)request.Outcome=1;
            request.State=native&&request.State==ReceiveState.Processing&&!disposed?ReceiveState.Completed:ReceiveState.Invalid;
            if(request.State==ReceiveState.Completed&&request.Outcome==0&&request.SealedPeer==null&&
                request.Peer is { } peer&&Matches(request,peer)&&TcpProcessOwnership.ProcessesMatch(peer.Peer))
                request.SealedPeer=new(peer,new(request.Id,request.Accepted.Id,request.Ordinal,request.State,request.Outcome));
            // A connection may close immediately after HTTP completion. Closed
            // sockets do not invalidate already completed parser occurrences.
            request.Http=null;
            Monitor.PulseAll(sync);
        }
    }
    internal ulong Owning(HttpContext context)
    {
        lock(sync) {
            if(disposed||!authority.Live())return 0;
            var matches=active.Values.Where(r=>r.State==ReceiveState.Processing&&ReferenceEquals(r.Http,context)).ToArray();
            return matches.Length==1?matches[0].Id:0;
        }
    }
    internal ReceiveRecord[] Snapshot()
    {
        lock(sync) {
            // Client HTTP completion may precede the server's DisposeContext.
            // Only wait for occurrences whose application work already returned,
            // and only for the set selected at this read. Live/new sibling work
            // cannot extend the fence. Neither timeout nor a pulse changes state;
            // Completed still requires the exact native retirement callback.
            var retiring=retained.Where(r=>r.ApplicationReturned&&r.State==ReceiveState.Processing).ToArray();
            if(retiring.Length!=0)ReceivingRetirementFence.Wait(sync,()=>!disposed&&authority.Live()&&
                retiring.Any(r=>r.State==ReceiveState.Processing),TimeSpan.FromSeconds(1));
            bool valid=!disposed&&authority.Live();
            return retained.Select(r=>new ReceiveRecord(r.Id,r.Accepted.Id,r.Ordinal,valid?r.State:ReceiveState.Invalid,r.Outcome)).ToArray();
        }
    }
    // An exact retained native request owns its accepted socket. No endpoint,
    // port, PID or caller-created HttpContext can select a socket here.
    internal int LastPeerGate { get; private set; }
    static bool Matches(Request request,PeerCapture capture)=>capture.Request==request.Id&&
        capture.Connection==request.Accepted.Id&&capture.Ordinal==request.Ordinal&&capture.NativeRoot==request.NativeRoot&&
        capture.Trace==request.Trace&&capture.Parent==request.Parent;
    internal TcpProcessPeer? TransportPeer(ulong request)
    {
        lock(sync) {
            LastPeerGate=21;
            if(disposed||!authority.Live())return null;
            var matches=retained.Where(r=>r.Id==request).ToArray();
            LastPeerGate=22;
            if(matches.Length!=1)return null;
            var item=matches[0];
            LastPeerGate=23;
            if(item.State!=ReceiveState.Completed||item.Outcome!=0)return null;
            LastPeerGate=24;
            if(item.SealedPeer is not { } seal||!Matches(item,seal.Capture)||
                seal.Completion!=new ReceiveRecord(item.Id,item.Accepted.Id,item.Ordinal,item.State,item.Outcome))return null;
            LastPeerGate=25;
            if(item.IdentityReplayed||item.Trace==null||item.Parent==null||
                retained.Count(r=>r.Trace==item.Trace&&r.Parent==item.Parent)!=1)return null;
            LastPeerGate=26;
            if(!TcpProcessOwnership.ProcessesMatch(seal.Capture.Peer))return null;
            LastPeerGate=28;
            return !disposed&&authority.Live()&&item.State==ReceiveState.Completed&&item.Outcome==0&&
                ReferenceEquals(item.SealedPeer,seal) ? seal.Capture.Peer : null;
        }
    }
    // Source-document authority is separate from controller correlation. The
    // initial browser Document need not carry a traceparent. This opaque type
    // cannot be supplied to ControllerDestinationBinding's request identity.
    internal sealed class SourceDocumentPeer
    {
        readonly ReceivingRequestRuntime owner;
        readonly ulong request;
        readonly PeerSeal seal;
        readonly Transport transport;
        private SourceDocumentPeer(ReceivingRequestRuntime owner, ulong request, PeerSeal seal)
        {
            this.owner = owner; this.request = request; this.seal = seal;
            transport = Transport.Open(this)!;
        }
        internal static SourceDocumentPeer? Open(ReceivingRequestRuntime owner, ulong request)
        {
            lock (owner.sync) return owner.ReadDocumentSeal(request) is { } seal ? new(owner, request, seal) : null;
        }
        internal Transport? Peer
        {
            get { lock (owner.sync) return ReferenceEquals(owner.ReadDocumentSeal(request), seal) ? transport : null; }
        }
        // A G8 read exposes the pinned process identity, never K1's peer type.
        // Neither this object nor its Peer property can be assigned to a
        // ControllerDestinationSubject. A deliberate new bridge would require
        // a separate implementation and review; no conversion is provided.
        internal sealed class Transport
        {
            readonly TcpProcessPeer peer;
            private Transport(TcpProcessPeer peer) { this.peer = peer; }
            internal int ServerPid => peer.ServerPid;
            internal long ServerTicks => peer.ServerTicks;
            internal int ClientPid => peer.ClientPid;
            internal long ClientTicks => peer.ClientTicks;
            internal static Transport? Open(SourceDocumentPeer document)
            {
                lock (document.owner.sync)
                    return ReferenceEquals(document.owner.ReadDocumentSeal(document.request), document.seal)
                        ? new(document.seal.Capture.Peer) : null;
            }
        }
    }
    PeerSeal? ReadDocumentSeal(ulong request)
    {
        if (disposed || !authority.Live()) return null;
        var matches = retained.Where(r => r.Id == request).ToArray();
        if (matches.Length != 1) return null;
        var item = matches[0];
        if (item.State != ReceiveState.Completed || item.Outcome != 0 ||
            item.SealedPeer is not { } seal || !Matches(item, seal.Capture) ||
            seal.Completion != new ReceiveRecord(item.Id, item.Accepted.Id, item.Ordinal, item.State, item.Outcome) ||
            !TcpProcessOwnership.ProcessesMatch(seal.Capture.Peer)) return null;
        return !disposed && authority.Live() && ReferenceEquals(item.SealedPeer, seal) &&
            item.State == ReceiveState.Completed && item.Outcome == 0 ? seal : null;
    }
    // ONLY G8 may join this exact request to its response body hash/loader.
    // This method neither selects by hash nor mints a seal at claim time.
    internal SourceDocumentPeer? DocumentPeer(ulong request) => SourceDocumentPeer.Open(this, request);
    static bool NonzeroHex(string value)=>value.All(c=>c is >= '0' and <= '9' or >= 'a' and <= 'f')&&value.Any(c=>c!='0');
    static (string? Trace,string? Parent) IncomingIdentity(HttpContext http)
    {
        // Only the fixed-length identity is retained, never the header object.
        var values=http.Request.Headers["traceparent"];
        if(values.Count==1&&values[0] is { } identity&&identity.Length==55&&
            identity.StartsWith("00-",StringComparison.Ordinal)&&identity[35]=='-'&&identity[52]=='-'&&identity[53..]=="01") {
            var trace=identity.Substring(3,32);var parent=identity.Substring(36,16);
            if(NonzeroHex(trace)&&NonzeroHex(parent))return(trace,parent);
        }
        return(null,null);
    }
    // The join is read from the owned parser occurrence, never caller-created
    // HttpContext, Activity, diagnostics or an incoming receipt. All matches
    // (including incomplete/invalid ones) count, so replay cannot pick a winner.
    internal ReceivingSubject[] Subjects(string trace,string parent)
    {
        lock(sync) {
            bool valid=!disposed&&authority.Live();
            return retained.Where(r=>r.Trace==trace&&r.Parent==parent).Select(r=>new ReceivingSubject(
                new ReceiveRecord(r.Id,r.Accepted.Id,r.Ordinal,valid?r.State:ReceiveState.Invalid,r.Outcome),r.Action,r.IdentityReplayed)).ToArray();
        }
    }
    internal bool NativeMethodMatches(uint target,MethodInfo method)=>!disposed&&authority.MatchesTarget(target,method);
    internal MethodInfo? ActionFor(ulong request)
    {
        lock(sync) return !disposed&&authority.Live()?retained.SingleOrDefault(r=>r.Id==request&&r.State==ReceiveState.Completed)?.Action:null;
    }
    internal string? HttpMethodFor(ulong request)
    {
        lock(sync) return !disposed&&authority.Live()?retained.SingleOrDefault(r=>r.Id==request&&r.State==ReceiveState.Completed&&r.Outcome==0)?.HttpMethod:null;
    }
    internal MethodOccurrence? AsyncMethodOccurrence(ulong request,MethodInfo kickoff,MethodInfo move,IReadOnlySet<uint> controllers)
    {
        lock(sync) {
            if(disposed||!authority.Live())return null;
            var matches=retained.Where(r=>r.Id==request&&r.State==ReceiveState.Completed&&r.Outcome==0&&r.NativeRoot!=0).ToArray();
            if(matches.Length!=1||matches[0].Action!=kickoff)return null;
            return ReceivingAsyncProof.Read(authority,request,matches[0].NativeRoot,matches[0].CompletionSequence,matches[0].InlineCompletions,kickoff,move,controllers);
        }
    }
    // Identity-only fixture seam. Native targets are launch-pinned methods.
    // This does not certify their source spans or complete product gates.
    internal MethodOccurrence[] MethodOccurrences(IReadOnlySet<uint> synchronousTargets)
    {
        lock(sync) {
            if(disposed)return [];
            var records=authority.OwnerRecords();var result=new List<MethodOccurrence>();
            foreach(var request in retained.Where(r=>r.State==ReceiveState.Completed&&r.NativeRoot!=0)) {
                // The original parser occurrence must remain uniquely paired
                // and unambiguous. Nested roots invalidate this exact subject.
                var roots=records.Where(r=>r.Event.Id==request.NativeRoot).ToArray();
                if(roots.Length!=2||roots.Count(r=>r.Event.Phase==1)!=1||roots.Count(r=>r.Event.Phase==2)!=1||
                    roots.Any(r=>r.Relation!=1||r.Lifetime!=2||r.Root!=request.NativeRoot))continue;
                foreach(var group in records.Where(r=>r.Root==request.NativeRoot&&synchronousTargets.Contains(r.Event.Target)).GroupBy(r=>r.Event.Id)) {
                    var pair=group.ToArray();
                    if(pair.Length!=2||pair.Count(r=>r.Event.Phase==1)!=1||pair.Count(r=>r.Event.Phase==2)!=1||
                        pair.Any(r=>r.Relation!=2||r.Lifetime!=2)||pair[0].Event.Target!=pair[1].Event.Target)continue;
                    result.Add(new MethodOccurrence(request.Id,group.Key,pair[0].Event.Target,pair.Single(r=>r.Event.Phase==2).Event.Outcome));
                }
            }
            return result.ToArray();
        }
    }
    sealed class Application<T>(ReceivingRequestRuntime owner,IHttpApplication<T> inner):IHttpApplication<T> where T:notnull
    {
        [MethodImpl(MethodImplOptions.NoInlining)]
        public T CreateContext(IFeatureCollection features)
        {
            bool native=owner.authority.Capture("CreateContext");
            ulong root=native?owner.authority.CurrentOwner():0;
            var context=inner.CreateContext(features);owner.Created(context,features,native,root);return context;
        }
        // Keep the native probe in this synchronous frame; awaiting belongs to
        // Complete, so an async state-machine trampoline cannot change origin.
        [MethodImpl(MethodImplOptions.NoInlining)]
        public Task ProcessRequestAsync(T context)
        {
            bool native=owner.authority.Capture("ProcessRequestAsync");
            bool entered=owner.Enter(context,native,native?owner.authority.CurrentOwner():0);
            try { return Complete(context,inner.ProcessRequestAsync(context),entered); }
            catch { if(entered)owner.Leave(context,false);throw; }
        }
        async Task Complete(T context,Task task,bool entered)
        {
            bool success=false;
            try { await task;success=true; }
            finally { if(entered)owner.Leave(context,success); }
        }
        [MethodImpl(MethodImplOptions.NoInlining)]
        public void DisposeContext(T context,Exception? exception)
        {
            bool native=owner.authority.Capture("DisposeContext");
            bool fault=owner.RetirementFault(context,exception,1);
            bool closed=false;
            try { inner.DisposeContext(context,exception);closed=true; }
            finally { owner.Retire(context,native&&closed,fault||owner.RetirementFault(context,exception,2)); }
        }
    }
    public void Dispose()
    {
        lock(sync) {disposed=true;foreach(var request in retained)request.State=ReceiveState.Invalid;active.Clear();accepted.Clear();Monitor.PulseAll(sync);}
        // The native source retains its forwarding registration until the
        // SocketConnection closes/disposes it. Revoking evidence must not
        // detach the connection notification already captured by Kestrel.
        // After revocation the callback only forwards; it cannot record proof.
    }
}
