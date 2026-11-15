using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

internal static class SelectChangeTests
{
    public static void Run(TestLog log)
    {
        log.Section("[A1 SELECT] authenticated host proof grammar");
        ExecutionAuthority Evaluate(string mode, string? proof, bool trusted = true, string gesture = "keydown")
        {
            var capability = HostCapability.CreateForTest();
            var authority = ExecutionAuthority.Create(capability, true, mode);
            const string document = "0123456789abcdef0123456789abcdef";
            var key = authority.ArmKeyForScript;
            authority.AcceptAck($"ACK|{document}|0|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{document}|0|TXCE")}");
            var sequence = 0;
            void Emit(string body) => authority.OnMessage($"TRACEX1|{authority.ArmId}|{key}|{document}|0|{++sequence}|{body}");
            Emit("SENTINEL|1|1|" + gesture);
            Emit("SENTINEL|2|2|input");
            Emit("SENTINEL|3|3|change");
            if (proof is not null) Emit(proof);
            var trust = trusted ? "1" : "0";
            Emit($"ROOT|1|1|change|{trust}|0|5|0|ELEMENT|select|1|3|3");
            Emit($"BIND|1|1|change|{trust}|1|3|3");
            Emit("EXEC|1|1|1|7|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1|3|3");
            Emit("SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            return authority;
        }
        const string valid = "SELECT|1|1|keydown|2|2|3|3|1";
        foreach (var mode in new[] { "interaction", "change" })
        {
            var authority = Evaluate(mode, valid);
            log.Check(authority.Evaluate().RuntimeHandlerExecution == "CONFIRMED" && authority.BoundEventType == "change", "A1 SELECT valid proof " + mode);
        }
        var pointer = Evaluate("interaction", valid.Replace("keydown", "pointerdown", StringComparison.Ordinal), gesture: "pointerdown");
        log.Check(pointer.Evaluate().RuntimeHandlerExecution == "CONFIRMED", "A1 SELECT pointer proof");
        var nativeRealmGap = Evaluate("interaction", valid);
        nativeRealmGap.InvalidateSelectRealm();
        log.Check(nativeRealmGap.Evaluate().RuntimeHandlerExecution != "CONFIRMED" && nativeRealmGap.Evaluate().LinkedRegistrations.Length == 0,
            "A1 SELECT native frame history vetoes otherwise valid sealed proof");
        nativeRealmGap.InvalidateSelectRealm();
        log.Check(nativeRealmGap.Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 SELECT native realm veto is irreversible");
        foreach (var proof in new string?[] { null, "SELECT|1|1|keydown|2|2|3|3|0", "SELECT|1|1|keydown|2|2|3|2|1",
            "SELECT|1|1|click|2|2|3|3|1", "SELECT|1|1|keydown|2|1|3|3|1", "SELECT|1|1|keydown|2|2|4|4|1" })
        {
            var authority = Evaluate("interaction", proof);
            log.Check(authority.Evaluate().RuntimeHandlerExecution != "CONFIRMED" && authority.Evaluate().LinkedRegistrations.Length == 0, "A1 SELECT missing/corrupt proof refused");
        }
        log.Check(Evaluate("click", valid).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 SELECT click-only authority cannot bind change");
        log.Check(Evaluate("interaction", valid, false).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 SELECT untrusted root refused");
    }
}
