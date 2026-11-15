using System.IO.Pipelines;
using System.Reflection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Trace.ReceivingRequestSpike;

namespace Trace.RuntimeWitness.G8ResponseSpike;

// Reads the existing HTTP1 protocol, never an application-supplied counter or
// parser receipt. This is a bounded managed response window, not socket delivery.
// Counter equality cannot certify byte contents, pending aliases, or DOM nodes.
internal sealed class Http1ResponseWindow
{
    private const BindingFlags Flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
    private readonly HttpContext context;
    private readonly object protocol;
    private readonly object? output;
    private readonly IHttpResponseBodyFeature? body;
    private readonly PipeWriter? writer;
    private readonly FieldInfo? written;
    private readonly PropertyInfo? pending;
    private readonly PropertyInfo? producer;
    private readonly PropertyInfo? protocolWriter;
    private readonly Type http1, pipeWriter, http1Output;
    private string? failure;

    internal Http1ResponseWindow(HttpContext context)
    {
        this.context = context; protocol = context.Features;
        var assembly = NativeParserAuthority.Protocol.Assembly;
        http1 = assembly.GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.Http1Connection`1", true)!
            .MakeGenericType(NativeParserAuthority.HostingContext);
        pipeWriter = assembly.GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.HttpResponsePipeWriter", true)!;
        http1Output = assembly.GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.Http1OutputProducer", true)!;
        written = NativeParserAuthority.Protocol.GetField("_responseBytesWritten", Flags);
        pending = NativeParserAuthority.Protocol.GetProperty("UnflushedBytes", Flags);
        producer = NativeParserAuthority.Protocol.GetProperty("Output", Flags);
        protocolWriter = NativeParserAuthority.Protocol.GetProperty("ResponseBodyPipeWriter", Flags);
        try {
            body = context.Features.Get<IHttpResponseBodyFeature>(); writer = body?.Writer;
            output = protocol.GetType() == http1 ? producer?.GetValue(protocol) : null;
        } catch { failure = "G8_HTTP1_RESPONSE_PROFILE_UNSUPPORTED"; }
        Check(0, requireUnstarted: true);
    }

    internal string? Check(long expectedBytes, long? plannedLength = null, bool requireUnstarted = false)
    {
        if (failure != null) return failure;
        try {
            if (protocol.GetType() != http1 || written?.FieldType != typeof(long) || pending?.PropertyType != typeof(long) ||
                !ReferenceEquals(context.Features, protocol) || !ReferenceEquals(body, protocol) ||
                !ReferenceEquals(context.Features.Get<IHttpResponseFeature>(), protocol) ||
                !ReferenceEquals(context.Features.Get<IHttpRequestFeature>(), protocol) ||
                !ReferenceEquals(context.Features.Get<IHttpResponseBodyFeature>(), body) || writer?.GetType() != pipeWriter ||
                !ReferenceEquals(body.Writer, writer) || !ReferenceEquals(protocolWriter?.GetValue(protocol), writer) ||
                output?.GetType() != http1Output || !ReferenceEquals(producer?.GetValue(protocol), output))
                return failure = "G8_HTTP1_RESPONSE_PROFILE_UNSUPPORTED";
            // These responses do not preserve the renderer's byte stream even
            // when the protocol's application-byte counter happens to agree.
            int status = context.Response.StatusCode;
            if (HttpMethods.IsHead(context.Request.Method) || status < 200 || status is 204 or 205 or 304 ||
                context.Response.Headers.ContainsKey("Content-Encoding") ||
                plannedLength.HasValue && context.Response.ContentLength.HasValue && context.Response.ContentLength != plannedLength)
                return failure = "G8_HTTP1_RESPONSE_SEMANTICS_UNSUPPORTED";
            if (requireUnstarted && context.Response.HasStarted || expectedBytes < 0 ||
                (long)written.GetValue(protocol)! != expectedBytes || (long)pending.GetValue(protocol)! != 0)
                return failure = "G8_HTTP1_RESPONSE_WINDOW_CHANGED";
            return null;
        } catch { return failure = "G8_HTTP1_RESPONSE_PROFILE_UNSUPPORTED"; }
    }
}
