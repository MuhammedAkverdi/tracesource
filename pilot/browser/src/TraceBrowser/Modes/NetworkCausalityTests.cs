using System.Text.Json;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

internal static class NetworkCausalityTests
{
    public static void Run(TestLog log)
    {
        log.Section("[V127-A6 host] receipt, identity, stream and fail-closed bounds");
        var body = SyntheticTraceServer.A6NetworkCausality();
        using var doc = JsonDocument.Parse(body);
        var snapshot = doc.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        var set = NetworkCausalitySet.Parse(doc.RootElement, snapshot);
        log.Check(set.IsReady && set.Callsites.Count > 0, "host parses A6 whole-set receipt", set.Reason);
        log.Check(!NetworkCausalitySet.Parse(doc.RootElement, new string('0', 64)).IsReady,
            "host refuses stale snapshot");
        // B1 NO_GO root cause: a core.autocrlf checkout embedded CRLF fixture bytes while
        // the set was analyzed over LF; every V8 script hash then mismatched (0 confirmed).
        var servedIdentity = doc.RootElement.GetProperty("set").GetProperty("files").EnumerateArray().ToArray();
        string Sha(string text) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(text))).ToLowerInvariant();
        log.Check(servedIdentity.Length > 0 && servedIdentity.All(file =>
            {
                var served = Sha(SyntheticTraceServer.A6Served(file.GetProperty("file").GetString()!));
                return served == file.GetProperty("servedSha256").GetString() && served == file.GetProperty("fileSha256").GetString();
            }), "A6 synthetic server bytes equal the analyzed and served set identity on any checkout line endings");
        var crlf = SyntheticTraceServer.A6Source().Replace("\n", "\r\n", StringComparison.Ordinal);
        log.Check(servedIdentity.All(file => file.GetProperty("servedSha256").GetString() != Sha(crlf)),
            "CRLF bytes of the A6 fixture are a different script identity");
        using (var altered = JsonDocument.Parse(body.Replace("/api/history", "/api/forgery", StringComparison.Ordinal)))
            log.Check(NetworkCausalitySet.Parse(altered.RootElement, snapshot).Reason == "NETWORK_CAUSALITY_HASH_MISMATCH",
                "host refuses a tampered set body");
        var registry = new NetworkCausalityRegistry();
        var planned = registry.Prepare(set);
        log.Check(planned.Count == set.Callsites.Count(item => item.Support == "SUPPORTED"),
            "host plans one breakpoint per supported static fetch callsite");
        var first = planned[0];
        log.Check(first.Condition.EndsWith("a6Site(\"" + first.Token + "\",()=>fetch)", StringComparison.Ordinal),
            "breakpoint condition resolves fetch in the callsite scope");
        log.Check(first.Condition.Contains("a6Site(\"", StringComparison.Ordinal) &&
            System.Text.RegularExpressions.Regex.IsMatch("https://local.invalid/js/a6.js", first.UrlRegex),
            "breakpoint carries an opaque token and exact URL suffix");
        registry.ScriptParsed("1", first.Site.UrlPath, new string('f', 64));
        registry.Bind(first, "b1", [("1", first.Site.Line - 1, first.Site.Column)]);
        log.Check(first.Taint == "NETWORK_SCRIPT_CONTENT_MISMATCH", "deployed script hash mismatch taints callsite");
        registry.Invalidate("NETWORK_SESSION_LOCKED");
        log.Check(registry.State == "UNAVAILABLE" && first.Taint is not null, "session lock is sticky");

        var capability = HostCapability.CreateForTest();
        var authority = ExecutionAuthority.Create(capability, requireTrusted: false);
        const string document = "0123456789abcdef0123456789abcdef";
        var key = authority.ArmKeyForScript;
        var ack = $"ACK|{document}|0|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{document}|0|TXCE")}";
        log.Check(authority.AcceptAck(ack), "A6 stream test uses an authenticated A2 arm");
        string Message(int sequence, string payload) => $"TRACET6|{authority.ArmId}|{key}|{document}|0|{sequence}|{payload}";
        var gap = new NetworkCausalityStream(authority);
        gap.OnMessage(Message(1, "BEGIN|1|1|1|1|0"));
        gap.OnMessage(Message(3, "END|0"));
        log.Check(gap.Evaluate(ExecutionProvenance.Unavailable("TEST"), null, false).Reason == NetworkStatus.Gap,
            "stream sequence gap refuses all causality");
        var replay = new NetworkCausalityStream(authority);
        replay.OnMessage(Message(1, "BEGIN|1|1|1|0|0"));
        replay.OnMessage(Message(1, "END|0"));
        log.Check(replay.Evaluate(ExecutionProvenance.Unavailable("TEST"), null, false).Reason == NetworkStatus.Gap,
            "replayed sequence refuses causality");
        var forged = new NetworkCausalityStream(authority);
        forged.OnMessage(Message(1, "BEGIN|1|1|1|0|0").Replace(key, new string('f', 64), StringComparison.Ordinal));
        log.Check(forged.Evaluate(ExecutionProvenance.Unavailable("TEST"), null, false).Reason == NetworkStatus.Gap,
            "page-forged arm key refuses causality");
        var overflow = new NetworkCausalityStream(authority);
        overflow.OnMessage(Message(1, "BEGIN|1|1|1|0|1"));
        overflow.OnMessage(Message(2, "END|0"));
        log.Check(overflow.Evaluate(ExecutionProvenance.Unavailable("TEST"), null, false).Reason == NetworkStatus.Limit,
            "sticky operation overflow refuses causality");
        var oversized = new NetworkCausalityStream(authority);
        oversized.OnMessage(Message(1, "BEGIN|1|1|1|0|0") + new string('x', 2048));
        log.Check(oversized.Evaluate(ExecutionProvenance.Unavailable("TEST"), null, false).Reason == NetworkStatus.Limit &&
            oversized.Bodies.Count == 0, "oversized page-posted stream is refused before retention");
    }
}
