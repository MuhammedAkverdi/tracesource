using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

internal static class KeyBlurTests
{
    public static void Run(TestLog log)
    {
        log.Section("[A1 KEY BLUR & SUBMIT] authenticated host proof grammar");

        // --- SUBMIT ---
        ExecutionAuthority EvaluateSubmit(string mode, string? proof, bool trusted = true, string precursor = "keydown", bool duplicate = false)
        {
            var capability = HostCapability.CreateForTest();
            var authority = ExecutionAuthority.Create(capability, true, mode);
            const string document = "0123456789abcdef0123456789abcdef";
            var key = authority.ArmKeyForScript;
            authority.AcceptAck($"ACK|{document}|0|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{document}|0|TXCE")}");
            var sequence = 0;
            void Emit(string body) => authority.OnMessage($"TRACEX1|{authority.ArmId}|{key}|{document}|0|{++sequence}|{body}");
            Emit("SENTINEL|1|1|" + precursor);
            Emit("SENTINEL|2|2|submit");
            if (proof is not null) Emit(proof);
            if (duplicate && proof is not null) Emit(proof);
            var trust = trusted ? "1" : "0";
            Emit($"ROOT|1|1|submit|{trust}|0|5|0|ELEMENT|form|1|2|2");
            Emit($"BIND|1|1|submit|{trust}|1|2|2");
            Emit("EXEC|1|1|1|7|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1|2|2");
            Emit("SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            return authority;
        }

        const string validSubmit = "SUBMIT|1|1|2|2|1";
        foreach (var mode in new[] { "interaction", "submit" })
        {
            var auth = EvaluateSubmit(mode, validSubmit);
            log.Check(auth.Evaluate().RuntimeHandlerExecution == "CONFIRMED" && auth.BoundEventType == "submit", "A1 SUBMIT valid proof " + mode);
        }
        foreach (var mode in new[] { "interaction", "submit" })
        {
            var click = EvaluateSubmit(mode, validSubmit, precursor: "click");
            log.Check(click.Evaluate().RuntimeHandlerExecution == "CONFIRMED" && click.BoundEventType == "submit", "A1 SUBMIT trusted click proof " + mode);
            foreach (var proof in new string?[] { null, "SUBMIT|1|1|2|2|0", "SUBMIT|2|2|1|1|1", "SUBMIT|1|1|3|3|1", "SUBMIT|1|0|2|2|1", "SUBMIT|9|1|2|2|1" })
                log.Check(EvaluateSubmit(mode, proof, precursor: "click").Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 SUBMIT click malformed/missing proof refused " + mode);
            log.Check(EvaluateSubmit(mode, validSubmit, precursor: "click", duplicate: true).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 SUBMIT duplicate click proof refused " + mode);
            log.Check(EvaluateSubmit(mode, validSubmit, trusted: false, precursor: "click").Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 SUBMIT click untrusted submit refused " + mode);
        }
        foreach (var precursor in new[] { "pointerdown", "mousedown", "keyup", "submit", "-" })
            log.Check(EvaluateSubmit("submit", validSubmit, precursor: precursor).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 SUBMIT wrong precursor type refused " + precursor);
        log.Check(EvaluateSubmit("click", validSubmit, precursor: "click").Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 SUBMIT click arm still refuses submit");

        var submitRealmGap = EvaluateSubmit("interaction", validSubmit);
        submitRealmGap.InvalidateSelectRealm();
        log.Check(submitRealmGap.Evaluate().RuntimeHandlerExecution != "CONFIRMED" && submitRealmGap.Evaluate().State == "SUBMIT_PROOF_UNAVAILABLE",
            "A1 SUBMIT native realm veto produces SUBMIT_PROOF_UNAVAILABLE");

        foreach (var proof in new string?[] { null, "SUBMIT|1|1|2|2|0", "SUBMIT|2|2|1|1|1", "SUBMIT|1|1|3|3|1", "SUBMIT|1|0|2|2|1" })
        {
            var auth = EvaluateSubmit("interaction", proof);
            log.Check(auth.Evaluate().RuntimeHandlerExecution != "CONFIRMED" && auth.Evaluate().LinkedRegistrations.Length == 0,
                "A1 SUBMIT invalid/missing proof refused");
        }
        log.Check(EvaluateSubmit("click", validSubmit).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 SUBMIT click-only authority cannot bind submit");
        log.Check(EvaluateSubmit("interaction", validSubmit, false).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 SUBMIT untrusted root refused");

        // --- BLUR ---
        ExecutionAuthority EvaluateBlur(string mode, string? proof, bool trusted = true)
        {
            var capability = HostCapability.CreateForTest();
            var authority = ExecutionAuthority.Create(capability, true, mode);
            const string document = "0123456789abcdef0123456789abcdef";
            var key = authority.ArmKeyForScript;
            authority.AcceptAck($"ACK|{document}|0|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{document}|0|TXCE")}");
            var sequence = 0;
            void Emit(string body) => authority.OnMessage($"TRACEX1|{authority.ArmId}|{key}|{document}|0|{++sequence}|{body}");
            Emit("SENTINEL|1|1|keydown");
            Emit("SENTINEL|2|2|blur");
            if (proof is not null) Emit(proof);
            var trust = trusted ? "1" : "0";
            Emit($"ROOT|1|1|blur|{trust}|0|5|0|ELEMENT|input|1|2|2");
            Emit($"BIND|1|1|blur|{trust}|1|2|2");
            Emit("EXEC|1|1|1|7|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1|2|2");
            Emit("SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            return authority;
        }

        const string validBlur = "KEY_BLUR|1|1|2|2|1";
        foreach (var mode in new[] { "interaction", "blur" })
        {
            var auth = EvaluateBlur(mode, validBlur);
            log.Check(auth.Evaluate().RuntimeHandlerExecution == "CONFIRMED" && auth.BoundEventType == "blur", "A1 BLUR valid proof " + mode);
        }

        var blurRealmGap = EvaluateBlur("interaction", validBlur);
        blurRealmGap.InvalidateSelectRealm();
        log.Check(blurRealmGap.Evaluate().RuntimeHandlerExecution != "CONFIRMED" && blurRealmGap.Evaluate().State == "BLUR_PROOF_UNAVAILABLE",
            "A1 BLUR native realm veto produces BLUR_PROOF_UNAVAILABLE");

        foreach (var proof in new string?[] { null, "KEY_BLUR|1|1|2|2|0", "KEY_BLUR|2|2|1|1|1", "KEY_BLUR|1|1|3|3|1", "KEY_BLUR|1|0|2|2|1" })
        {
            var auth = EvaluateBlur("interaction", proof);
            log.Check(auth.Evaluate().RuntimeHandlerExecution != "CONFIRMED" && auth.Evaluate().LinkedRegistrations.Length == 0,
                "A1 BLUR invalid/missing proof refused");
        }
        log.Check(EvaluateBlur("click", validBlur).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 BLUR click-only authority cannot bind blur");
        log.Check(EvaluateBlur("interaction", validBlur, false).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 BLUR untrusted root refused");

        // --- KEY CHANGE ---
        ExecutionAuthority EvaluateKeyChange(string mode, string? proof, bool trusted = true, string gesture = "keydown", string root = "change")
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
            Emit("SENTINEL|3|3|" + root);
            if (proof is not null) Emit(proof);
            var trust = trusted ? "1" : "0";
            Emit($"ROOT|1|1|{root}|{trust}|0|5|0|ELEMENT|input|1|3|3");
            Emit($"BIND|1|1|{root}|{trust}|1|3|3");
            Emit("EXEC|1|1|1|7|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1|3|3");
            Emit("SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            return authority;
        }

        const string validKeyChange = "KEY_CHANGE|1|1|keydown|2|2|3|3|1";
        foreach (var mode in new[] { "interaction", "change" })
        {
            var auth = EvaluateKeyChange(mode, validKeyChange);
            log.Check(auth.Evaluate().RuntimeHandlerExecution == "CONFIRMED" && auth.BoundEventType == "change", "A1 KEY_CHANGE valid proof " + mode);
        }

        var pointerChange = EvaluateKeyChange("interaction", validKeyChange.Replace("keydown", "pointerdown", System.StringComparison.Ordinal), gesture: "pointerdown");
        log.Check(pointerChange.Evaluate().RuntimeHandlerExecution == "CONFIRMED", "A1 KEY_CHANGE pointer proof");

        var keyChangeRealmGap = EvaluateKeyChange("interaction", validKeyChange);
        keyChangeRealmGap.InvalidateSelectRealm();
        log.Check(keyChangeRealmGap.Evaluate().RuntimeHandlerExecution != "CONFIRMED" && keyChangeRealmGap.Evaluate().State == "SELECT_CHANGE_PROOF_UNAVAILABLE",
            "A1 KEY_CHANGE native realm veto produces SELECT_CHANGE_PROOF_UNAVAILABLE");

        foreach (var proof in new string?[] { null, "KEY_CHANGE|1|1|keydown|2|2|3|3|0", "KEY_CHANGE|1|1|keydown|2|2|3|2|1",
            "KEY_CHANGE|1|1|click|2|2|3|3|1", "KEY_CHANGE|1|1|keydown|2|1|3|3|1", "KEY_CHANGE|1|1|keydown|2|2|4|4|1" })
        {
            var auth = EvaluateKeyChange("interaction", proof);
            log.Check(auth.Evaluate().RuntimeHandlerExecution != "CONFIRMED" && auth.Evaluate().LinkedRegistrations.Length == 0,
                "A1 KEY_CHANGE invalid/missing proof refused");
        }
        log.Check(EvaluateKeyChange("click", validKeyChange).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_CHANGE click-only authority cannot bind change");
        log.Check(EvaluateKeyChange("interaction", validKeyChange, false).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_CHANGE untrusted root refused");
        const string validKeyUp = "KEY_UP|1|1|keydown|2|2|3|3|1";
        var keyUp = EvaluateKeyChange("keyup", validKeyUp, root: "keyup");
        log.Check(keyUp.Evaluate().RuntimeHandlerExecution == "CONFIRMED" && keyUp.BoundEventType == "keyup", "A1 KEY_UP explicit typed key proof");
        keyUp.InvalidateSelectRealm();
        log.Check(keyUp.Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_UP native realm veto");
        foreach (var proof in new string?[] { null, "KEY_UP|1|1|keydown|2|2|3|3|0", "KEY_UP|1|1|pointerdown|2|2|3|3|1",
            "KEY_UP|1|1|keydown|2|1|3|3|1", "KEY_UP|1|1|keydown|2|2|3|2|1", validKeyChange })
            log.Check(EvaluateKeyChange("keyup", proof, root: "keyup").Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_UP invalid input proof refused");
        log.Check(EvaluateKeyChange("keyup", validKeyUp, false, root: "keyup").Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_UP untrusted root refused");
        log.Check(EvaluateKeyChange("interaction", validKeyUp, root: "keyup").Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_UP requires explicit arm");

        // --- KEY_UP_DIRECT (content-preserving navigation and dismiss keys) ---
        ExecutionAuthority EvaluateKeyDirect(string mode, string? proof, string keyClass = "NAV", bool trusted = true)
        {
            var capability = HostCapability.CreateForTest();
            var authority = ExecutionAuthority.Create(capability, true, mode);
            const string document = "0123456789abcdef0123456789abcdef";
            var key = authority.ArmKeyForScript;
            authority.AcceptAck($"ACK|{document}|0|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{document}|0|TXCE")}");
            var sequence = 0;
            void Emit(string body) => authority.OnMessage($"TRACEX1|{authority.ArmId}|{key}|{document}|0|{++sequence}|{body}");
            Emit("SENTINEL|1|1|keydown");
            Emit("SENTINEL|2|2|keyup");
            if (proof is not null) Emit(proof);
            var trust = trusted ? "1" : "0";
            Emit($"ROOT|1|1|keyup|{trust}|0|5|0|ELEMENT|input|1|2|2");
            Emit($"BIND|1|1|keyup|{trust}|1|2|2");
            Emit("EXEC|1|1|1|7|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1|2|2");
            Emit("SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            return authority;
        }

        const string validNav = "KEY_UP_DIRECT|1|1|NAV|2|2|1";
        const string validDismiss = "KEY_UP_DIRECT|1|1|DISMISS|2|2|1";

        foreach (var mode in new[] { "interaction", "keyup" })
        {
            var navAuth = EvaluateKeyDirect(mode, validNav);
            log.Check(navAuth.Evaluate().RuntimeHandlerExecution == "CONFIRMED" && navAuth.BoundEventType == "keyup", "A1 KEY_UP_DIRECT valid NAV proof " + mode);

            var dismissAuth = EvaluateKeyDirect(mode, validDismiss, keyClass: "DISMISS");
            log.Check(dismissAuth.Evaluate().RuntimeHandlerExecution == "CONFIRMED" && dismissAuth.BoundEventType == "keyup", "A1 KEY_UP_DIRECT valid DISMISS proof " + mode);
        }

        var directRealmGap = EvaluateKeyDirect("interaction", validNav);
        directRealmGap.InvalidateSelectRealm();
        log.Check(directRealmGap.Evaluate().RuntimeHandlerExecution != "CONFIRMED" && directRealmGap.Evaluate().State == "KEY_UP_PROOF_UNAVAILABLE",
            "A1 KEY_UP_DIRECT native realm veto produces KEY_UP_PROOF_UNAVAILABLE");

        foreach (var proof in new string?[] { null, "KEY_UP_DIRECT|1|1|NAV|2|2|0", "KEY_UP_DIRECT|2|2|NAV|1|1|1",
            "KEY_UP_DIRECT|1|1|WRITE|2|2|1", "KEY_UP_DIRECT|1|1|OTHER|2|2|1", "KEY_UP_DIRECT|1|1|NAV|2|1|1",
            "KEY_UP_DIRECT|1|0|NAV|2|2|1", "KEY_UP_DIRECT|1|1|NAV|3|3|1", validKeyChange })
        {
            var auth = EvaluateKeyDirect("interaction", proof);
            log.Check(auth.Evaluate().RuntimeHandlerExecution != "CONFIRMED" && auth.Evaluate().LinkedRegistrations.Length == 0,
                "A1 KEY_UP_DIRECT invalid/missing proof refused");
        }

        log.Check(EvaluateKeyDirect("click", validNav).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_UP_DIRECT click-only authority cannot bind keyup");
        log.Check(EvaluateKeyDirect("submit", validNav).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_UP_DIRECT submit authority cannot bind keyup");
        log.Check(EvaluateKeyDirect("blur", validNav).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_UP_DIRECT blur authority cannot bind keyup");
        log.Check(EvaluateKeyDirect("change", validNav).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_UP_DIRECT change authority cannot bind keyup");
        log.Check(EvaluateKeyDirect("interaction", validNav, trusted: false).Evaluate().RuntimeHandlerExecution != "CONFIRMED", "A1 KEY_UP_DIRECT untrusted root refused");
    }
}
