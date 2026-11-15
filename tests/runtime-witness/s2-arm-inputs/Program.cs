using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json.Nodes;
using Trace.Browser.Trace;
using Trace.Browser.Testing;

int passed = 0, failed = 0, armRequests = 0, legacyRequests = 0;
void Check(bool ok, string code) { if (ok) passed++; else { failed++; Console.WriteLine("FAIL=" + code); } }
using var templatesJson = System.Text.Json.JsonDocument.Parse(SyntheticTraceServer.A4TemplateOrigins());
var snapshot = templatesJson.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
var bindings = JsonNode.Parse(SyntheticTraceServer.UiBindings())!;
bindings["snapshotSha256"] = snapshot;
string Envelope(string ui, string templates, string attributes) =>
    "{\"schemaVersion\":\"trace.pilot.arm-inputs/1\",\"bindings\":" + ui +
    ",\"templates\":" + templates + ",\"attributes\":" + attributes + "}";
var templateBody = SyntheticTraceServer.A4TemplateOrigins();
var attributeBody = SyntheticTraceServer.A4AttributeOrigins();
// Receipts cover exact raw JSON bytes; preserve the inner sets like the server.
var valid = Envelope(bindings.ToJsonString(), templateBody, attributeBody);
var reservation = new TcpListener(IPAddress.Loopback, 0); reservation.Start();
var port = ((IPEndPoint)reservation.LocalEndpoint).Port; reservation.Stop();
using var server = new HttpListener(); server.Prefixes.Add($"http://127.0.0.1:{port}/"); server.Start();
string body = valid; int status = 200;
var serve = Task.Run(async () => {
    try { while (server.IsListening) {
        var context = await server.GetContextAsync();
        var path = context.Request.Url!.AbsolutePath;
        bool arm = path == "/__trace/arm-inputs";
        if (arm) armRequests++; else legacyRequests++;
        var output = arm ? body : path == TraceServerClient.UiBindingsPath ? bindings.ToJsonString()
            : path == TraceServerClient.TemplateOriginsPath ? SyntheticTraceServer.A4TemplateOrigins()
            : SyntheticTraceServer.A4AttributeOrigins();
        var bytes = Encoding.UTF8.GetBytes(output);
        context.Response.StatusCode = arm ? status : 200;
        context.Response.ContentType = "application/json"; context.Response.ContentLength64 = bytes.Length;
        await context.Response.OutputStream.WriteAsync(bytes); context.Response.Close();
    }} catch (Exception ex) when (ex is HttpListenerException or ObjectDisposedException) { }
});
using var client = new TraceServerClient(new Uri($"http://127.0.0.1:{port}/"));
client.Unlock(SyntheticTraceServer.Token);
var positive = await client.GetArmInputsAsync();
Check(positive.Result.Outcome == TraceOutcome.Ready && positive.Bindings.Count == 2, "ARM_BINDINGS");
Check(positive.Templates.IsReady && positive.Attributes.IsReady, "ARM_MATCHED_RECEIPTS");
Check(armRequests == 1 && legacyRequests == 0, "ARM_SINGLE_REQUEST");
foreach (var malformed in new[] { "{}", "null", valid.Replace("trace.pilot.arm-inputs/1", "trace.pilot.arm-inputs/2"),
    valid.Replace(SyntheticPage.RazorTraceId, "INVALID") }) {
    body = malformed;
    var rejected = await client.GetArmInputsAsync();
    Check(rejected.Result.Outcome == TraceOutcome.Stopped && rejected.Bindings.Count == 0 &&
        !rejected.Templates.IsReady && !rejected.Attributes.IsReady, "ARM_MALFORMED");
}
foreach (var field in new[] { "templates", "attributes" }) {
    var changed = JsonNode.Parse(field == "templates" ? templateBody : attributeBody)!;
    changed["setSha256"] = new string('0', 64);
    body = Envelope(bindings.ToJsonString(), field == "templates" ? changed.ToJsonString() : templateBody,
        field == "attributes" ? changed.ToJsonString() : attributeBody);
    var rejected = await client.GetArmInputsAsync();
    Check(rejected.Result.Outcome == TraceOutcome.Ready && !rejected.Attributes.IsReady &&
        (field == "attributes" ? rejected.Templates.IsReady : !rejected.Templates.IsReady), "ARM_STALE_RECEIPT");
}
var crossed = JsonNode.Parse(bindings.ToJsonString())!; crossed["snapshotSha256"] = new string('0', 64);
body = Envelope(crossed.ToJsonString(), templateBody, attributeBody);
var mismatch = await client.GetArmInputsAsync();
Check(!mismatch.Templates.IsReady && !mismatch.Attributes.IsReady, "ARM_CROSS_SNAPSHOT");
status = 409; body = "{\"state\":\"TRACE_STOPPED\",\"reason\":\"SOURCE_CHANGED_AFTER_SNAPSHOT\"}";
var stopped = await client.GetArmInputsAsync();
Check(stopped.Result.Outcome == TraceOutcome.Stopped && stopped.Result.Reason == "SOURCE_CHANGED_AFTER_SNAPSHOT", "ARM_STOP_REASON");
status = 401; Check((await client.GetArmInputsAsync()).Result.Outcome == TraceOutcome.AuthRequired, "ARM_AUTH");
status = 404; var fallback = await client.GetArmInputsAsync();
Check(fallback.Result.Outcome == TraceOutcome.Ready && fallback.Bindings.Count == 2 &&
    fallback.Templates.IsReady && fallback.Attributes.IsReady && legacyRequests == 3, "ARM_LEGACY_FALLBACK");
server.Stop(); await serve;
Console.WriteLine($"ARM_INPUTS pass={passed} fail={failed} WRONG_CONFIRMED=0 claims=0");
return failed == 0 ? 0 : 1;
