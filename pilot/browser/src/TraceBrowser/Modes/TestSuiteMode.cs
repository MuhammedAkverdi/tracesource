using System.Reflection;
using System.Text.Json;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// `TRACE_BROWSER.exe --test-suite`: the offline checks that need no GUI.
///
/// Covers the golden parity with the DevTools panel (V10 section 11), the address
/// scheme policy (section 13), the trace id grammar (section 8) and the server auth
/// and bounds behaviour (section 24). Loopback only; no network.
/// </summary>
internal static class TestSuiteMode
{
    public static int Run(string[] args)
    {
        ConsoleHost.WriteLine("TRACE_BROWSER_TEST_SUITE");
        var log = new TestLog();
        if (Environment.GetEnvironmentVariable("TRACE_CONFIDENCE_TEST_FOCUS") == "1")
        {
            ConfidenceTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_UI_SOURCE_TEST_FOCUS") == "1")
        {
            UiSourceCurrentPathTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_JQ_RUNTIME_TEST_FOCUS") == "1")
        {
            JqueryRuntimeIdentityTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_BROWSER_SESSION_SUMMARY_FOCUS") == "1")
        {
            BrowserSessionSummaryTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A1_KEY_BLUR_FOCUS") == "1")
        {
            KeyBlurTests.Run(log);
            SelectChangeTests.Run(log);
            ExecutionProvenanceTests(log);
            AuditB3HostTests(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A1_SELECT_FOCUS") == "1")
        {
            SelectChangeTests.Run(log);
            ExecutionProvenanceTests(log);
            AuditB3HostTests(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }

        if (Environment.GetEnvironmentVariable("TRACE_BACKEND_BINDING_TEST_FOCUS") == "1")
        {
            BackendInteractionBindingTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }

        if (Environment.GetEnvironmentVariable("TRACE_INTEGRATED_TEST_FOCUS") == "1")
        {
            IntegratedAcceptanceTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }

        if (Environment.GetEnvironmentVariable("TRACE_A2_TEST_FOCUS") == "B3")
        {
            // A2 B3 host validator probes (from the independent audit).
            AuditB3HostTests(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A3_TEST_FOCUS") == "1")
        {
            // V12.7-A3 host template origin tests only.
            TemplateOriginTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A4_TEST_FOCUS") == "1")
        {
            // V12.7-A4 host dynamic attribute tests only.
            DynamicAttributeTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A5_TEST_FOCUS") == "1")
        {
            // V12.7-A5 host dynamic DOM provenance tests only.
            DynamicDomTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A6_TEST_FOCUS") == "1")
        {
            NetworkCausalityTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A7_TEST_FOCUS") == "1")
        {
            BrowserCdpVerificationTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A8_TEST_FOCUS") == "1")
        {
            LiveSourceAuthorityTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_NAV_TEST_FOCUS") == "1")
        {
            NavigationCausalityTests.Run(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A2_TEST_FOCUS") == "EXECUTION")
        {
            ExecutionProvenanceTests(log);
            ConsoleHost.WriteLine($"PASSED={log.Passed}");
            ConsoleHost.WriteLine($"FAILED={log.Failed}");
            return log.Failed == 0 ? 0 : 1;
        }

        GoldenParity(log, args);
        UrlPolicyTests(log);
        TraceIdTests(log);
        CaptureMessageTests(log);
        ServerAuthTests(log).GetAwaiter().GetResult();
        StaticLocatorTests(log).GetAwaiter().GetResult();
        EventRegistrationTests(log);
        ExecutionProvenanceTests(log);
        SelectChangeTests.Run(log);
        KeyBlurTests.Run(log);
        AuditB3HostTests(log);
        if (Environment.GetEnvironmentVariable("TRACE_UI_SOURCE_CASES_PATH") is not null) UiSourceCurrentPathTests.Run(log);
        TemplateOriginTests.Run(log);
        DynamicAttributeTests.Run(log);
        DynamicDomTests.Run(log);
        NetworkCausalityTests.Run(log);
        BrowserCdpVerificationTests.Run(log);
        LiveSourceAuthorityTests.Run(log);
        NavigationCausalityTests.Run(log);

        JqueryRuntimeIdentityTests.Run(log);
        BackendInteractionBindingTests.Run(log);
        IntegratedAcceptanceTests.Run(log);
        BrowserSessionSummaryTests.Run(log);
        ConfidenceTests.Run(log);

        ConsoleHost.WriteLine("");
        ConsoleHost.WriteLine($"PASSED={log.Passed}");
        ConsoleHost.WriteLine($"FAILED={log.Failed}");
        ConsoleHost.WriteLine(log.Failed == 0 ? "TEST_SUITE_PASS" : "TEST_SUITE_FAIL");
        return log.Failed == 0 ? 0 : 1;
    }

    private static void EventRegistrationTests(TestLog log)
    {
        log.Section("[V127 A1] static registration correlation remains conservative");
        var first = new EventRegistrationCorrelation.Candidate("click", ".history-action", true);
        var second = new EventRegistrationCorrelation.Candidate("click", ".history-action", true);
        log.Check(EventRegistrationCorrelation.Classify("click", ".history-action", [first, second]) == "STATIC_BINDING_AMBIGUOUS",
            "two approved static candidates for one runtime registration are ambiguous");
        log.Check(EventRegistrationCorrelation.Classify("click", ".history-action", [first]) == "SOURCE_AUTHORITY_UNVERIFIED",
            "one matching selector without proven source registration location stays unverified");
        log.Check(EventRegistrationCorrelation.Classify("click", ".dynamic", [first]) == "SOURCE_AUTHORITY_UNVERIFIED",
            "dynamic unmatched selector does not gain static authority");
        log.Check(EventRegistrationCorrelation.Classify("click", ".history-action",
            [new EventRegistrationCorrelation.Candidate("click", ".history-action", false)]) == "SOURCE_AUTHORITY_UNVERIFIED",
            "unapproved static evidence is ignored");
    }

    private static void ExecutionProvenanceTests(TestLog log)
    {
        log.Section("[V127 A2 FIX1] host execution authority: only the authenticated closure stream counts");
        var capability = HostCapability.CreateForTest();
        const string Doc = "0123456789abcdef0123456789abcdef";

        // Builds exactly what the genuine document-start closure would post.
        (ExecutionAuthority Authority, Func<string, string> Message) Arm(bool requireTrusted = true, string flags = "TXCE", int epoch = 0)
        {
            var authority = ExecutionAuthority.Create(capability, requireTrusted);
            var key = authority.ArmKeyForScript;
            var ack = $"ACK|{Doc}|{epoch}|{flags}|{capability.Mac($"ack|{authority.ArmId}|{key}|{Doc}|{epoch}|{flags}")}";
            log.Check(authority.AcceptAck(ack), "authenticated acknowledgement accepted");
            var sequence = 0;
            return (authority, body => $"TRACEX1|{authority.ArmId}|{key}|{Doc}|{epoch}|{++sequence}|{body}");
        }
        const string Root = "ROOT|1|1|click|1|0|6|0|ELEMENT|strong|1";
        const string Bind = "BIND|1|1|click|1|1";
        const string Exact = "EXEC|1|1|1|7|0|LINKED_EXACT|1|BUBBLING|ACTIVE|1";
        const string Ambiguous = "EXEC|1|2|1|0|-1|REGISTRATION_LINK_AMBIGUOUS|2|AT_TARGET|-|1";
        static string Seal(int executions, int root, int total = 9, string reasons = "APPLICATION_HANDLER_IDENTITY_UNVERIFIED") =>
            $"SEAL|1|SEALED|{executions}|1|{root}|0|0|{total}|{reasons}";
        // Unit streams use event identity 1/root occurrence 1. Each nested
        // dispatch gets a fresh identity and occurrence before its DISPATCH.
        static string WithInstance(string body)
        {
            var fields = body.Split('|');
            return fields[0] switch
            {
                "ROOT" or "BIND" => body + "|1|1",
                "EXEC" => body + (fields.Length > 3 && fields[3] == "2" ? "|2|2" : "|1|1"),
                "DISPATCH" => body + "|" + fields[2] + "|" + fields[2],
                _ => body
            };
        }
        ExecutionProvenance Run(IEnumerable<string> bodies, bool requireTrusted = true, string flags = "TXCE", Action<ExecutionAuthority, Func<string, string>>? extra = null)
        {
            var (authority, message) = Arm(requireTrusted, flags);
            foreach (var body in bodies)
            {
                var fields = body.Split('|');
                if (fields[0] == "ROOT") authority.OnMessage(message("SENTINEL|1|1|" + fields[3]));
                else if (fields[0] == "DISPATCH") authority.OnMessage(message("SENTINEL|" + fields[2] + "|" + fields[2] + "|" + fields[6]));
                authority.OnMessage(message(WithInstance(body)));
            }
            extra?.Invoke(authority, message);
            return authority.Evaluate();
        }

        var linked = Run([Root, Bind, Exact, Ambiguous, Seal(2, 2)]);
        log.Check(linked is { IsSealed: true, RuntimeHandlerExecution: "CONFIRMED", RuntimeRegistration: "CONFIRMED", LinkedRootExecutions: 1, AmbiguousExecutions: 1 } &&
                  linked.LinkedRegistrations.SequenceEqual([7]), "exact authenticated stream: one linked root execution, registration 7");
        log.Check(linked is { JQueryDispatch: "UNVERIFIED", ApplicationHandler: "UNVERIFIED", SourceAuthority: "UNVERIFIED", RootTrusted: true },
            "jQuery, application handler and source authority are never promoted");
        var ambiguousOnly = Run([Root, Bind, Ambiguous.Replace("EXEC|1|2|", "EXEC|1|1|", StringComparison.Ordinal), Seal(1, 1)]);
        log.Check(ambiguousOnly is { IsSealed: true, RuntimeHandlerExecution: "UNVERIFIED" }, "ambiguous registrations are UNVERIFIED");

        // Page imitation: anything without the private arm key or the ack MAC.
        var imitation = Run([], extra: (authority, message) =>
        {
            foreach (var forged in new[] { Root, Bind, Exact, Seal(1, 1) })
                authority.OnMessage($"TRACEX1|{authority.ArmId}|{new string('0', 64)}|{Doc}|0|1|{forged}");
            authority.OnMessage("{\"runtimeHandlerExecution\":\"CONFIRMED\"}");
        });
        log.Check(imitation is { IsSealed: false, RuntimeHandlerExecution: "UNVERIFIED", State: "EXECUTION_SEAL_MISSING" },
            "messages without the arm key (and page CONFIRMED strings) are ignored");
        var forgedAck = ExecutionAuthority.Create(capability, true);
        log.Check(!forgedAck.AcceptAck($"ACK|{Doc}|0|TXCE|{new string('a', 64)}") && forgedAck.Evaluate().State == "EXECUTION_ARM_NOT_AUTHENTICATED",
            "a forged acknowledgement is refused");
        var otherCapability = ExecutionAuthority.Create(capability, true);
        var foreignAck = $"ACK|{Doc}|0|TXCE|{HostCapability.CreateForTest().Mac($"ack|{otherCapability.ArmId}|{otherCapability.ArmKeyForScript}|{Doc}|0|TXCE")}";
        log.Check(!otherCapability.AcceptAck(foreignAck), "an acknowledgement under another capability is refused");
        var refused = ExecutionAuthority.Create(capability, true);
        log.Check(!refused.AcceptAck("REFUSED|AUTH") && refused.Evaluate().State == "EXECUTION_ARM_AUTH", "a closure refusal stays a refusal");

        void Refused(string name, string expected, IEnumerable<string> bodies, bool requireTrusted = true, Action<ExecutionAuthority, Func<string, string>>? extra = null)
        {
            var result = Run(bodies, requireTrusted, extra: extra);
            log.Check(result.RuntimeHandlerExecution == "UNVERIFIED" && result.State == expected, name, result.State);
        }
        Refused("unknown registration id above the closure's registration total", "EXECUTION_REPORT_INCONSISTENT", [Root, Bind, Exact, Seal(1, 1, total: 6)]);
        Refused("stale registration epoch on an exact link", "EXECUTION_LINK_INCONSISTENT", [Root, Bind, "EXEC|1|1|1|7|3|LINKED_EXACT|1|BUBBLING|ACTIVE|1", Seal(1, 1)]);
        Refused("stale document epoch in the header", "EXECUTION_EPOCH_MISMATCH", [], extra: (authority, _) =>
            authority.OnMessage($"TRACEX1|{authority.ArmId}|{authority.ArmKeyForScript}|{Doc}|4|1|{Root}"));
        Refused("document reset after arm", "DOCUMENT_EPOCH_CHANGED", [Root, Bind, Exact, "EPOCH|1"]);
        Refused("another document instance", "EXECUTION_DOCUMENT_MISMATCH", [], extra: (authority, _) =>
            authority.OnMessage($"TRACEX1|{authority.ArmId}|{authority.ArmKeyForScript}|{new string('f', 32)}|0|1|{Root}"));
        Refused("root of another event type (trusted mousedown for a click arm)", "EXECUTION_MESSAGE_MALFORMED", [Root.Replace("click", "mousedown", StringComparison.Ordinal)]);
        Refused("bind of another event type", "EXECUTION_MESSAGE_MALFORMED", [Root, Bind.Replace("click", "keydown", StringComparison.Ordinal)]);
        Refused("untrusted root bound to a trusted-only arm", "EXECUTION_UNTRUSTED_ROOT", [Root.Replace("|click|1|", "|click|0|", StringComparison.Ordinal), "BIND|1|1|click|0|1"]);
        Refused("replayed message sequence", "EXECUTION_STREAM_SEQUENCE", [Root], extra: (authority, _) =>
            authority.OnMessage($"TRACEX1|{authority.ArmId}|{authority.ArmKeyForScript}|{Doc}|0|1|{Bind}"));
        Refused("duplicate execution id", "EXECUTION_MESSAGE_MALFORMED", [Root, Bind, Exact, Exact]);
        Refused("exact link with two candidates", "EXECUTION_LINK_INCONSISTENT", [Root, Bind, "EXEC|1|1|1|7|0|LINKED_EXACT|2|BUBBLING|ACTIVE|1"]);
        Refused("ambiguous link with one candidate", "EXECUTION_LINK_INCONSISTENT", [Root, Bind, "EXEC|1|1|1|0|-1|REGISTRATION_LINK_AMBIGUOUS|1|BUBBLING|-|1"]);
        Refused("exact link without a registration id", "EXECUTION_LINK_INCONSISTENT", [Root, Bind, "EXEC|1|1|1|0|0|LINKED_EXACT|1|BUBBLING|ACTIVE|1"]);
        foreach (var lifecycle in new[] { "UNVERIFIED_DOCUMENT_RESET", "UNVERIFIED_CROSS_REALM", "UNVERIFIED_REMOVAL", "UNVERIFIED_DUPLICATE_LIFECYCLE",
                     "UNVERIFIED_ONCE_LIFECYCLE", "UNVERIFIED_SIGNAL_LIFECYCLE" })
            Refused("exact link with lifecycle " + lifecycle, "EXECUTION_LINK_INCONSISTENT",
                [Root, Bind, $"EXEC|1|1|1|7|0|LINKED_EXACT|1|BUBBLING|{lifecycle}|1", Seal(1, 1)]);
        var duplicateUnverified = Run([Root, Bind, "EXEC|1|1|1|0|-1|REGISTRATION_LINK_UNVERIFIED|1|BUBBLING|-|1", Seal(1, 1)]);
        log.Check(duplicateUnverified.RuntimeHandlerExecution == "UNVERIFIED" && duplicateUnverified.LinkedRegistrations.Length == 0,
            "B4-01 host: ambiguous duplicate lifecycle cannot confirm execution", duplicateUnverified.State);
        var zeroRoot = Run([], extra: (authority, message) =>
        {
            authority.OnMessage(message(Root + "|0|0"));
            authority.OnMessage(message("SENTINEL|1|1|click"));
            authority.OnMessage(message(Bind + "|0|0"));
            authority.OnMessage(message(Exact + "|0|0"));
            authority.OnMessage(message(Seal(1, 1)));
        });
        log.Check(zeroRoot.RuntimeHandlerExecution == "UNVERIFIED" && zeroRoot.LinkedRegistrations.Length == 0 &&
                  zeroRoot.Reasons.Contains("UNVERIFIED_EARLY_SENTINEL"),
            "B4-02 host: root instance 0 stays non-authoritative after a later sentinel", zeroRoot.State);
        var optionsExact = Run([Root, Bind, "EXEC|1|1|1|7|0|LINKED_EXACT|1|BUBBLING|UNVERIFIED_OPTIONS|1", Seal(1, 1)]);
        log.Check(optionsExact is { RuntimeHandlerExecution: "CONFIRMED" } && optionsExact.Reasons.Contains("LIFECYCLE_UNCERTAIN_AT_EXECUTION"),
            "an object-options registration stays exact with an explicit lifecycle gap", optionsExact.State);
        Refused("execution id beyond 4096", "EXECUTION_MESSAGE_MALFORMED", [Root, Bind, "EXEC|1|4097|1|7|0|LINKED_EXACT|1|BUBBLING|ACTIVE|1"]);
        Refused("nesting depth beyond 8", "EXECUTION_MESSAGE_MALFORMED", [Root, Bind, Exact, "DISPATCH|1|2|1|1|9|ping|0|1"]);
        Refused("dispatch id beyond 64", "EXECUTION_MESSAGE_MALFORMED", [Root, Bind, Exact, "DISPATCH|1|65|1|1|1|ping|0|1"]);
        Refused("page-text-shaped field", "EXECUTION_MESSAGE_MALFORMED", [Root.Replace("strong", "Hesap No 123", StringComparison.Ordinal)]);
        Refused("seal counts that disagree with the stream", "EXECUTION_REPORT_INCONSISTENT", [Root, Bind, Exact, Seal(3, 3)]);
        Refused("messages after the seal", "EXECUTION_MESSAGE_AFTER_SEAL", [Root, Bind, Exact, Seal(1, 1), Exact]);
        Refused("duplicate bind", "EXECUTION_DUPLICATE_BIND", [Root, Bind, Bind]);
        Refused("missing dispatch instance", "EXECUTION_MESSAGE_MALFORMED", [], extra: (authority, message) =>
        {
            authority.OnMessage(message("SENTINEL|1|1|click"));
            authority.OnMessage(message(Root));
        });
        Refused("replayed occurrence", "EXECUTION_MESSAGE_MALFORMED", [Root, Bind], extra: (authority, message) =>
            authority.OnMessage(message("SENTINEL|1|1|click")));
        Refused("D1/D2 occurrence reorder", "EXECUTION_MESSAGE_MALFORMED", [Root, Bind], extra: (authority, message) =>
        {
            authority.OnMessage(message("SENTINEL|1|3|click"));
            authority.OnMessage(message("SENTINEL|1|2|click"));
        });
        Refused("one Event identity announced with another type", "EXECUTION_MESSAGE_MALFORMED", [Root, Bind], extra: (authority, message) =>
            authority.OnMessage(message("SENTINEL|1|2|mousedown")));
        Refused("root naming an occurrence of another Event identity", "EXECUTION_MESSAGE_MALFORMED", [], extra: (authority, message) =>
        {
            authority.OnMessage(message("SENTINEL|1|1|click"));
            authority.OnMessage(message(Root + "|2|1"));
        });
        Refused("root naming an unannounced occurrence", "EXECUTION_MESSAGE_MALFORMED", [], extra: (authority, message) =>
            authority.OnMessage(message(Root + "|1|1")));
        Refused("child dispatch claiming the root occurrence", "EXECUTION_MESSAGE_MALFORMED", [Root, Bind, Exact], extra: (authority, message) =>
            authority.OnMessage(message("DISPATCH|1|2|1|1|1|click|0|4|1|1")));
        Refused("bind naming a later occurrence than its root", "EXECUTION_MESSAGE_MALFORMED", [Root], extra: (authority, message) =>
        {
            authority.OnMessage(message("SENTINEL|1|2|click"));
            authority.OnMessage(message(Bind + "|1|2"));
        });
        Refused("page-shaped occurrence string", "EXECUTION_MESSAGE_MALFORMED", [Root, Bind], extra: (authority, message) =>
            authority.OnMessage(message("SENTINEL|1|D2|click")));
        Refused("EXEC from D2 under root D1", "EXECUTION_DISPATCH_INSTANCE_MISMATCH", [Root, Bind], extra: (authority, message) =>
        {
            authority.OnMessage(message("SENTINEL|1|2|click"));
            authority.OnMessage(message(Exact + "|1|2"));
        });
        var gapped = Run([], extra: (authority, message) =>
        {
            foreach (var body in new[] { "SENTINEL|3|5|click", Root + "|3|5", Bind + "|3|5", Exact + "|3|5", Seal(1, 1) })
                authority.OnMessage(message(body));
        });
        log.Check(gapped is { RuntimeHandlerExecution: "CONFIRMED" } && gapped.LinkedRegistrations.SequenceEqual([7]),
            "occurrences no record names may be skipped; the named root occurrence still binds", gapped.State);
        var unobserved = Run([], extra: (authority, message) =>
        {
            foreach (var body in new[] { Root + "|0|0", Bind + "|0|0", Exact + "|0|0", Seal(1, 1) })
                authority.OnMessage(message(body));
        });
        log.Check(unobserved is { IsSealed: true, RuntimeHandlerExecution: "UNVERIFIED", LinkedRootExecutions: 0 } &&
                  unobserved.Reasons.Contains("UNVERIFIED_EARLY_SENTINEL") && unobserved.Reasons.Contains("ROOT_EXECUTION_NOT_AUTHORITATIVE"),
            "a root without an observed occurrence is never authoritative (host-enforced)", unobserved.State);
        Refused("no seal", "EXECUTION_SEAL_MISSING", [Root, Bind, Exact]);
        Refused("never bound", "EXECUTION_INTERACTION_NOT_BOUND", [Root, Exact, "SEAL|0|NOT_BOUND|0|0|0|0|0|9|-"]);
        var oversized = Run([Root, Bind], extra: (authority, message) => authority.OnMessage(message("EXEC|1|1|1|7|0|LINKED_EXACT|1|BUBBLING|ACTIVE|1|" + new string('A', 3000))));
        log.Check(oversized.RuntimeHandlerExecution == "UNVERIFIED", "an oversized message is not accepted", oversized.State);
        foreach (var (flags, state) in new[] { ("tXCE", "EXECUTION_FRAME_NOT_TOP"), ("TxCE", "EXECUTION_OBSERVER_UNAVAILABLE"),
                     ("TXcE", "EXECUTION_CHANNEL_UNAVAILABLE"), ("TXCe", "DOCUMENT_EPOCH_UNVERIFIABLE") })
        {
            var result = Run([Root, Bind, Exact, Seal(1, 1)], flags: flags);
            log.Check(result.RuntimeHandlerExecution == "UNVERIFIED" && result.State == state, $"acknowledged capability gap {flags} is UNVERIFIED", result.State);
        }
        var nested = Run([Root.Replace("|click|1|0|", "|click|1|1|", StringComparison.Ordinal), Bind, Exact, Seal(1, 1)]);
        log.Check(nested is { IsSealed: true, RuntimeHandlerExecution: "UNVERIFIED" } && nested.Reasons.Contains("ROOT_EXECUTION_NOT_AUTHORITATIVE"),
            "a nested root carries no execution authority");
        var invocation = Run([Root, Bind, Exact, Seal(1, 1, reasons: "UNVERIFIED_LISTENER_INVOCATION")]);
        log.Check(invocation is { RuntimeHandlerExecution: "UNVERIFIED", LinkedRootExecutions: 0 } && invocation.Reasons.Contains("ROOT_EXECUTION_NOT_AUTHORITATIVE"),
            "a wrapper invoked outside the browser's own listener call removes execution authority", invocation.State);
        var observerError = Run([Root, Bind, Exact, Seal(1, 1, reasons: "EXECUTION_OBSERVER_ERROR")]);
        log.Check(observerError.RuntimeHandlerExecution == "UNVERIFIED", "an observer error removes execution authority");
        var limited = Run([Root, Bind, Exact, "LIMIT|1|EXECUTION_TRACE_LIMIT", Seal(1, 1)]);
        log.Check(limited is { RuntimeHandlerExecution: "CONFIRMED" } && limited.Reasons.Contains("EXECUTION_TRACE_LIMIT"),
            "a trace limit is explicit PARTIAL, never silent");
        var child = Run([Root, Bind, Exact, "DISPATCH|1|2|1|1|1|click|0|4", "EXEC|1|2|2|8|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1",
            "SEAL|1|SEALED|2|2|1|0|1|9|-"]);
        log.Check(child is { RuntimeHandlerExecution: "CONFIRMED", ChildDispatches: 1, SyntheticChildDispatches: 1, MaxNestingDepth: 1 } &&
                  child.LinkedRegistrations.SequenceEqual([7]), "a synthetic child execution never counts as the trusted root");
        Refused("child dispatch whose parent execution is in another dispatch", "EXECUTION_MESSAGE_MALFORMED",
            [Root, Bind, Exact, "DISPATCH|1|2|1|1|1|click|0|4", "EXEC|1|2|2|8|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1", "DISPATCH|1|3|2|1|2|click|0|4"]);

        var (privacy, privacyMessage) = Arm();
        privacy.OnMessage(privacyMessage("SENTINEL|1|1|click"));
        foreach (var body in new[] { Root, Bind, Exact, Seal(1, 1) }) privacy.OnMessage(privacyMessage(WithInstance(body)));
        log.Check(privacy.Bodies.Length == 5 && privacy.Bodies.All(body => !body.Contains(privacy.ArmKeyForScript, StringComparison.Ordinal)),
            "retained message bodies never contain the arm key");

        log.Section("[V127 A2 FIX1] host capability and control scripts");
        log.Check(capability.InjectInto("a" + HostCapability.Placeholder + "b") is { Length: 66 } injected && !injected.Contains("@@", StringComparison.Ordinal) &&
                  capability.InjectInto(HostCapability.Placeholder + HostCapability.Placeholder) is null && capability.InjectInto("none") is null,
            "the capability is injected exactly once or not at all");
        log.Check(capability.Verify("seal|x", capability.Mac("seal|x")) && !capability.Verify("seal|y", capability.Mac("seal|x")),
            "HMAC verification is exact");
        var arm = ExecutionAuthority.Create(capability, true);
        var install = CaptureScript.Install("trace-next-x", arm.ArmId, null, true);
        var armScript = CaptureScript.Arm(arm);
        log.Check(install.Contains("'use strict'", StringComparison.Ordinal) && install.Contains("executionStage(armId, listener, frameListener)", StringComparison.Ordinal) &&
                  !install.Contains(arm.ArmKeyForScript, StringComparison.Ordinal) && !install.Contains(arm.ArmAuth, StringComparison.Ordinal),
            "the capture script stages its listener and holds no key or authenticator");
        log.Check(!install.Contains("__traceNextInteraction", StringComparison.Ordinal) && !install.Contains("__traceDocId", StringComparison.Ordinal) &&
                  !install.Contains("addEventListener('click'", StringComparison.Ordinal),
            "no public NEXT INTERACTION global, no document expando, no page-path listener registration");
        log.Check(armScript.Contains("'use strict'", StringComparison.Ordinal) && armScript.Contains(arm.ArmAuth, StringComparison.Ordinal) &&
                  CaptureScript.Seal(arm).Contains(arm.SealAuth, StringComparison.Ordinal) && CaptureScript.Cancel(arm).Contains(arm.DisarmAuth, StringComparison.Ordinal),
            "arm, seal and cancel carry host authenticators in separate strict scripts");

        var observed = new InteractionOutcome(InteractionOutcome.Observed, "strong", null, "LIVE_PAGE_NOT_STATICALLY_INSTRUMENTED",
            Structural: StructuralMatch.Parse(JsonDocument.Parse("{\"state\":\"LIVE_ACTIONABLE_TARGET_NOT_FOUND\",\"rawTarget\":\"strong\"}").RootElement),
            Execution: linked);
        var facts = InteractionReport.Evaluate(observed);
        log.Check(facts is { RawInteraction: "CONFIRMED", RuntimeHandlerExecution: "CONFIRMED", ApplicationHandler: "UNVERIFIED",
            JQueryDispatch: "UNVERIFIED", SourceAuthority: "UNVERIFIED", SourceChain: "UNVERIFIED", Synthetic: false },
            "operator facts keep runtime execution separate from source authority");
        var text = InteractionReport.Describe(observed);
        log.Check(text.Contains("APPLICATION HANDLER: UNVERIFIED", StringComparison.Ordinal) &&
                  text.Contains("JQUERY DISPATCH: UNVERIFIED", StringComparison.Ordinal), "report text has the A2 rows");
        var missing = InteractionReport.Evaluate(observed with { Execution = null });
        log.Check(missing is { RuntimeHandlerExecution: "UNVERIFIED", RuntimeRegistration: "UNVERIFIED" }, "no authority means UNVERIFIED");
    }

    // ------------------------------------------------- section 11: golden parity

    private static void GoldenParity(TestLog log, string[] args)
    {
        log.Section("[golden] browser and DevTools panel agree on identical slices");

        var json = LoadGoldens(args);
        if (json is null)
        {
            log.Check(false, "panel goldens available");
            return;
        }

        JsonElement root;
        try
        {
            root = JsonDocument.Parse(json).RootElement;
        }
        catch (JsonException error)
        {
            log.Check(false, "panel goldens parse", error.Message);
            return;
        }

        var cases = Js.Get(root, "cases");
        if (!Js.IsArray(cases))
        {
            log.Check(false, "panel goldens contain cases");
            return;
        }

        foreach (var entry in cases!.Value.EnumerateArray())
        {
            var name = Js.AsString(Js.Get(entry, "name")) ?? "unnamed";
            var traceId = Js.AsString(Js.Get(entry, "traceId")) ?? "";
            var evidence = Js.Get(entry, "evidence");
            var expectsThrow = Js.Get(entry, "throws") is { ValueKind: JsonValueKind.True };
            var expectedView = Js.Get(entry, "view");

            TraceResult? result;
            try
            {
                result = PilotTraceResultBuilder.Build(evidence, traceId);
            }
            catch (TraceRenderException)
            {
                log.Check(expectsThrow, $"{name}: fails closed exactly where the panel throws");
                continue;
            }

            if (expectsThrow)
            {
                log.Check(false, $"{name}: expected to fail closed like the panel, but rendered");
                continue;
            }

            if (expectedView is not { ValueKind: JsonValueKind.Object })
            {
                log.Check(result is null, $"{name}: returns nothing, as the panel does");
                continue;
            }

            if (result is null)
            {
                log.Check(false, $"{name}: panel rendered a view but the browser returned nothing");
                continue;
            }

            var view = EvidenceView.Build(result, null, null);
            var mismatch = Compare(view, expectedView.Value);
            log.Check(mismatch is null, $"{name}: renders exactly what the panel renders", mismatch);
        }
    }

    /// <summary>Returns the first difference, or null when the two views agree.</summary>
    private static string? Compare(EvidenceView actual, JsonElement expected)
    {
        if (actual.MetaTag != Js.AsString(Js.Get(expected, "metaTag")))
        {
            return $"metaTag {actual.MetaTag} != {Js.Str(expected, "metaTag")}";
        }

        if (actual.MetaId != Js.AsString(Js.Get(expected, "metaId")))
        {
            return $"metaId {actual.MetaId} != {Js.Str(expected, "metaId")}";
        }

        if (actual.MetaCommit != Js.AsString(Js.Get(expected, "metaCommit")))
        {
            return $"metaCommit {actual.MetaCommit} != {Js.Str(expected, "metaCommit")}";
        }

        if (actual.StatusLevel != Js.AsString(Js.Get(expected, "statusLevel")))
        {
            return $"statusLevel {actual.StatusLevel} != {Js.Str(expected, "statusLevel")}";
        }

        if (actual.StatusReason != Js.AsString(Js.Get(expected, "statusReason")))
        {
            return $"statusReason {actual.StatusReason} != {Js.Str(expected, "statusReason")}";
        }

        var expectedCards = Js.Get(expected, "cards");
        if (!Js.IsArray(expectedCards)) return "expected cards missing";

        var list = expectedCards!.Value.EnumerateArray().ToList();
        if (list.Count != actual.Cards.Count)
        {
            return $"card count {actual.Cards.Count} != {list.Count}";
        }

        for (var i = 0; i < list.Count; i++)
        {
            var card = actual.Cards[i];
            var want = list[i];

            if (card.Kind != Js.AsString(Js.Get(want, "kind")))
            {
                return $"card[{i}].kind {card.Kind} != {Js.Str(want, "kind")}";
            }

            if (card.Kind == "edge")
            {
                if (card.Text != Js.AsString(Js.Get(want, "text")))
                {
                    return $"card[{i}].text {Quote(card.Text)} != {Quote(Js.AsString(Js.Get(want, "text")))}";
                }
                continue;
            }

            if (card.Type != Js.AsString(Js.Get(want, "type")))
            {
                return $"card[{i}].type {card.Type} != {Js.Str(want, "type")}";
            }

            if (card.State != Js.AsString(Js.Get(want, "state")))
            {
                return $"card[{i}].state {card.State} != {Js.Str(want, "state")}";
            }

            if (card.Content != Js.AsString(Js.Get(want, "content")))
            {
                return $"card[{i}].content {Quote(card.Content)} != {Quote(Js.AsString(Js.Get(want, "content")))}";
            }
        }

        return null;
    }

    private static string Quote(string? value) =>
        value is null ? "null" : "\"" + value.Replace("\n", "\\n") + "\"";

    private static string? LoadGoldens(string[] args)
    {
        // An explicit path is honoured so the repository test can point at a freshly
        // generated file; otherwise the copy embedded at build time is used, which
        // is what makes the clean-room run self-contained.
        var index = Array.FindIndex(args, argument =>
            string.Equals(argument, "--golden", StringComparison.OrdinalIgnoreCase));

        if (index >= 0 && index + 1 < args.Length)
        {
            var path = args[index + 1];
            return File.Exists(path) ? File.ReadAllText(path) : null;
        }

        var assembly = Assembly.GetExecutingAssembly();
        var name = assembly.GetManifestResourceNames()
            .FirstOrDefault(resource => resource.EndsWith("panel-goldens.json", StringComparison.Ordinal));

        if (name is null) return null;

        using var stream = assembly.GetManifestResourceStream(name);
        if (stream is null) return null;

        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    // -------------------------------------------- section 13: navigation policy

    private static void UrlPolicyTests(TestLog log)
    {
        log.Section("[navigation] address bar accepts http and https only");

        log.Check(UrlPolicy.Check("https://bank.example/portal").IsAllowed, "https allowed");
        log.Check(UrlPolicy.Check("http://127.0.0.1:8080/app").IsAllowed, "http allowed");
        log.Check(UrlPolicy.Check("bank.example/portal").Url == "https://bank.example/portal",
            "a bare host is upgraded to https, never treated as a path");

        foreach (var blocked in new[]
                 {
                     "file:///C:/Windows/win.ini",
                     "Z:\\ExampleProject",
                     "javascript:alert(1)",
                     "data:text/html,<h1>x</h1>",
                     "chrome://settings",
                     "edge://policy",
                     "view-source:https://bank.example"
                 })
        {
            var check = UrlPolicy.Check(blocked);
            log.Check(!check.IsAllowed && check.Decision == UrlDecision.BlockedScheme,
                $"blocked: {blocked.Split(':')[0]}", check.Reason);
        }

        log.Check(!UrlPolicy.Check("").IsAllowed, "empty address refused");
        log.Check(!UrlPolicy.IsNavigationAllowed("file:///C:/secret.txt"), "page-initiated file navigation refused");
        log.Check(!UrlPolicy.IsNavigationAllowed("javascript:void(0)"), "page-initiated javascript navigation refused");
        log.Check(UrlPolicy.IsNavigationAllowed(UrlPolicy.Blank), "about:blank permitted internally");
        log.Check(UrlPolicy.IsNavigationAllowed("https://bank.example/"), "https navigation permitted");
    }

    private static void CaptureMessageTests(TestLog log)
    {
        log.Section("[capture privacy] page messages are allow-listed before display");
        var safe = CaptureMessage.Parse("""{"source":"trace-next-interaction","nonce":"n","status":"CAPTURED","tag":"button","targetPath":[0,3,1],"reason":"LIVE_PAGE_NOT_STATICALLY_INSTRUMENTED"}""");
        log.Check(safe?.Tag == "button" && safe.TargetPath == "0.3.1", "structural tag and path accepted");
        var forged = CaptureMessage.Parse("""{"source":"trace-next-interaction","nonce":"n","status":"CAPTURED","tag":"SECRET-FORM-VALUE","targetPath":[0,-1],"reason":"SECRET-REASON"}""");
        log.Check(forged?.Tag is null && forged?.TargetPath is null && forged?.Reason is null,
            "page-supplied text, invalid path and unknown reason discarded");
    }

    // --------------------------------------------- BANK V12.6: static structural locators

    private static string WithStatic(string staticJson) =>
        SyntheticTraceServer.UiBindings()
            .Replace(SyntheticPage.StaticLocatorsJson, staticJson, StringComparison.Ordinal)
            .Replace(SyntheticPage.StaticLocatorsSha256,
                Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(staticJson))).ToLowerInvariant(),
                StringComparison.Ordinal);

    private static async Task StaticLocatorTests(TestLog log)
    {
        log.Section("[V126 static locators] exact transport, grammar and authority");
        var trace = new SyntheticTraceServer();
        using var server = new LoopbackHttpServer(trace.Handle);
        using var client = new TraceServerClient(new Uri(server.Origin));
        client.Unlock(SyntheticTraceServer.Token);

        var (ok, set) = await client.GetUiBindingsAsync();
        log.Check(ok.Outcome == TraceOutcome.Ready && set.StaticCount == 10 && set.StaticSetSha256 == SyntheticPage.StaticLocatorsSha256,
            "[static] exact server set accepted with its SHA-256 receipt", $"{set.StaticCount}/{set.StaticSetSha256}");
        log.Check(set.Count == 2, "[static] HTTP-proven runtime locators unchanged", set.Count.ToString());
        log.Check(!set.StaticJson.Contains("schemaVersion", StringComparison.Ordinal) && !set.StaticJson.Contains("sourceAnchor", StringComparison.Ordinal),
            "[static] only allow-listed fields reach the page");

        var valid = SyntheticPage.StaticLocatorsJson;
        trace.UiBindingsBody = SyntheticTraceServer.UiBindings().Replace("\"approveButton\"", "\"approveButtonX\"", StringComparison.Ordinal);
        var (tampered, tamperedSet) = await client.GetUiBindingsAsync();
        log.Check(tampered.Outcome == TraceOutcome.Stopped && tampered.Reason == "STATIC_LOCATOR_SET_HASH_MISMATCH" && tamperedSet.StaticCount == 0,
            "[static] a set changed in transit is refused (hash receipt)", tampered.Reason);

        foreach (var (label, body) in new[]
        {
            ("unknown action", valid.Replace("\"action\":\"LINK\"", "\"action\":\"CSS_SELECTOR\"", StringComparison.Ordinal)),
            ("unexpected attribute", valid.Replace("\"id\":\"detailsLink\"", "\"class\":\"btn\",\"id\":\"detailsLink\"", StringComparison.Ordinal)),
            ("visible text field", valid.Replace("\"tag\":\"a\"", "\"tag\":\"a\",\"text\":\"Details\"", StringComparison.Ordinal)),
            ("bound element without binding", valid.Replace("\"binding\":\"JQUERY_DIRECT\"", "\"binding\":null", StringComparison.Ordinal)),
            ("jQuery binding without id", valid.Replace("\"attributes\":{\"id\":\"refreshPanel\"}", "\"attributes\":{\"name\":\"refreshPanel\"}", StringComparison.Ordinal)),
            ("not discriminating", valid.Replace("\"ancestry\":{\"anchorId\":\"toolbar\",\"anchorTag\":\"div\",\"tags\":[\"span\"]}", "\"ancestry\":null", StringComparison.Ordinal)),
            ("ancestry too deep", valid.Replace("\"tags\":[\"span\"]", "\"tags\":[\"span\",\"div\",\"div\",\"div\",\"div\",\"div\",\"div\"]", StringComparison.Ordinal)),
            ("link tag mismatch", valid.Replace("\"tag\":\"a\"", "\"tag\":\"div\"", StringComparison.Ordinal)),
            ("bad locator id", valid.Replace(SyntheticPage.LocatorApprove, "NOT-A-LOCATOR", StringComparison.Ordinal)),
            ("duplicate locator id", valid.Replace(SyntheticPage.LocatorTwinB, SyntheticPage.LocatorTwinA, StringComparison.Ordinal)),
            ("inline onclick without hash", valid.Replace("\"binding\":\"INLINE_ONCLICK\"", "\"binding\":null", StringComparison.Ordinal))
        })
        {
            log.Check(body != valid, $"[static] mutation applies: {label}");
            trace.UiBindingsBody = WithStatic(body);
            var (refused, none) = await client.GetUiBindingsAsync();
            log.Check(refused.Outcome == TraceOutcome.Stopped && refused.Reason == "MALFORMED_UI_BINDINGS" && none.StaticCount == 0,
                $"[static] refused: {label}", refused.Reason);
        }

        trace.UiBindingsBody = SyntheticTraceServer.UiBindings()
            .Replace($",\"staticLocatorSetSha256\":\"{SyntheticPage.StaticLocatorsSha256}\",\"staticLocators\":{valid}", string.Empty, StringComparison.Ordinal);
        var (older, olderSet) = await client.GetUiBindingsAsync();
        log.Check(older.Outcome == TraceOutcome.Ready && olderSet.StaticCount == 0 && olderSet.Count == 2,
            "[static] a server without static locators means no structural matching, nothing guessed");
        trace.UiBindingsBody = null;

        log.Section("[V126 structural claim] the page is never authority");
        const string Head = """{"source":"trace-next-interaction","nonce":"n","status":"CAPTURED","tag":"strong","structural":""";
        StructuralMatch? Claim(string structural) => CaptureMessage.Parse(Head + structural + "}")?.Structural;
        var proven = Claim($$"""{"state":"STRUCTURAL_MATCH_PROVEN","rawTarget":"strong","actionableTarget":"button","ancestorDepth":1,"locatorId":"{{SyntheticPage.LocatorApprove}}","action":"BUTTON","binding":null,"staticMatches":1,"liveMatches":1}""");
        log.Check(proven?.IsProven == true && proven.Authorize(set).IsProven, "[claim] exact server locator accepted");
        var forged = Claim("""{"state":"STRUCTURAL_MATCH_PROVEN","rawTarget":"strong","actionableTarget":"button","ancestorDepth":1,"locatorId":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","action":"BUTTON","binding":null,"staticMatches":1,"liveMatches":1}""");
        log.Check(forged?.Authorize(set).State == StructuralMatch.NotAuthoritative, "[claim] locatorId outside the server set refused", forged?.Authorize(set).State);
        var wrongAction = Claim($$"""{"state":"STRUCTURAL_MATCH_PROVEN","rawTarget":"strong","actionableTarget":"a","ancestorDepth":1,"locatorId":"{{SyntheticPage.LocatorApprove}}","action":"LINK","binding":null,"staticMatches":1,"liveMatches":1}""");
        log.Check(wrongAction?.Authorize(set).State == StructuralMatch.NotAuthoritative, "[claim] action differing from the server refused");
        var notUnique = Claim($$"""{"state":"STRUCTURAL_MATCH_PROVEN","rawTarget":"button","actionableTarget":"button","ancestorDepth":0,"locatorId":"{{SyntheticPage.LocatorTwinA}}","action":"BUTTON","binding":null,"staticMatches":2,"liveMatches":1}""");
        log.Check(notUnique?.State == StructuralMatch.NotAuthoritative, "[claim] a 'proven' claim with two static matches refused");
        var liveDuplicate = Claim($$"""{"state":"STRUCTURAL_MATCH_PROVEN","rawTarget":"button","actionableTarget":"button","ancestorDepth":0,"locatorId":"{{SyntheticPage.LocatorDuplicate}}","action":"BUTTON","binding":null,"staticMatches":1,"liveMatches":2}""");
        log.Check(liveDuplicate?.State == StructuralMatch.NotAuthoritative, "[claim] a 'proven' claim with two live matches refused");
        log.Check(Claim("""{"state":"NEAREST_MATCH","rawTarget":"strong"}""") is null, "[claim] unknown structural state dropped");
        var tooDeep = Claim($$"""{"state":"STRUCTURAL_MATCH_PROVEN","rawTarget":"strong","actionableTarget":"button","ancestorDepth":9,"locatorId":"{{SyntheticPage.LocatorApprove}}","action":"BUTTON","binding":null,"staticMatches":1,"liveMatches":1}""");
        log.Check(tooDeep?.State == StructuralMatch.NotAuthoritative, "[claim] ancestor depth beyond the bound refused");
        var text = Claim("""{"state":"LIVE_STATIC_BINDING_NOT_FOUND","rawTarget":"SECRET-DOM-TEXT","actionableTarget":"Approve now"}""");
        log.Check(text?.RawTarget is null && text?.ActionableTarget is null, "[claim] page-supplied text in tag fields discarded");

        log.Section("[V126 report] missing build identity keeps the structural match, never promotes the source");
        var observed = new InteractionOutcome(InteractionOutcome.Observed, "strong", null, "LIVE_PAGE_NOT_STATICALLY_INSTRUMENTED",
            Counters: new CaptureCounters(0, 0, 0, false, false, false, false, null), Structural: proven!.Authorize(set));
        var facts = InteractionReport.Evaluate(observed);
        log.Check(facts is { LiveInteraction: "CONFIRMED", StructuralMatch: "CONFIRMED", BuildAuthority: "UNVERIFIED", SourceChain: "UNVERIFIED" } &&
                  facts.BuildReason == InteractionReport.BuildIdUnavailable,
            "[report] LIVE CONFIRMED | STRUCTURAL CONFIRMED | BUILD UNVERIFIED | SOURCE UNVERIFIED");
        var withMarker = observed with { Counters = new CaptureCounters(0, 0, 0, false, false, false, true, null) };
        log.Check(InteractionReport.Evaluate(withMarker) is { BuildAuthority: "UNVERIFIED", SourceChain: "UNVERIFIED", BuildReason: InteractionReport.BuildIdUnattested },
            "[report] a page build marker is not an attestation");
        var unmatched = observed with { Structural = forged!.Authorize(set) };
        log.Check(InteractionReport.Evaluate(unmatched) is { StructuralMatch: "UNVERIFIED", StructuralReason: StructuralMatch.NotAuthoritative, SourceChain: "UNVERIFIED" },
            "[report] a refused claim is UNVERIFIED");
        log.Check(!InteractionReport.Describe(observed).Contains(SyntheticPage.DomText, StringComparison.Ordinal), "[report] no visible text");
    }

    // ------------------------------------------------ section 8: trace id grammar

    private static void TraceIdTests(TestLog log)
    {
        log.Section("[trace id] grammar is exactly ^[a-f0-9]{64}$");

        log.Check(TraceId.IsValid(SyntheticPage.TraceId), "64 lowercase hex accepted");
        log.Check(!TraceId.IsValid(SyntheticPage.TraceId.ToUpperInvariant()), "uppercase refused");
        log.Check(!TraceId.IsValid(SyntheticPage.TraceId[..63]), "63 characters refused");
        log.Check(!TraceId.IsValid(SyntheticPage.TraceId + "a"), "65 characters refused");
        log.Check(!TraceId.IsValid(SyntheticPage.MalformedTraceId), "non-hex refused");
        log.Check(!TraceId.IsValid(""), "empty refused");
        log.Check(!TraceId.IsValid(null), "null refused");
        log.Check(!TraceId.IsValid(" " + SyntheticPage.TraceId), "leading space refused, not trimmed");
    }

    // ---------------------------------------------- section 24: server behaviour

    private static async Task ServerAuthTests(TestLog log)
    {
        log.Section("[server] auth, grammar and bounds");

        var trace = new SyntheticTraceServer();
        using var server = new LoopbackHttpServer(trace.Handle);
        var origin = new Uri(server.Origin);

        using (var noToken = new TraceServerClient(origin))
        {
            var result = await noToken.CheckReadyAsync();
            log.Check(result.Outcome == TraceOutcome.AuthRequired, "no token gives AUTH_REQUIRED", result.Reason);
        }

        using (var badToken = new TraceServerClient(origin))
        {
            badToken.Unlock(SyntheticTraceServer.WrongToken);
            var result = await badToken.CheckReadyAsync();
            log.Check(result.Outcome == TraceOutcome.AuthRequired, "wrong token is refused, controlled", result.Reason);
        }

        using (var client = new TraceServerClient(origin))
        {
            client.Unlock(SyntheticTraceServer.Token);

            var ready = await client.CheckReadyAsync();
            log.Check(ready.Outcome == TraceOutcome.Ready, "correct token reaches ready", ready.Reason);

            var valid = await client.QueryInteractionAsync(SyntheticPage.TraceId);
            log.Check(valid.Outcome == TraceOutcome.Slice, "valid trace id returns the exact slice", valid.Reason);
            log.Check(valid.MatchCount == 1, "match count is one");

            var unknown = await client.QueryInteractionAsync(SyntheticPage.UnknownTraceId);
            log.Check(unknown.Outcome == TraceOutcome.Slice && unknown.MatchCount == 0,
                "an unknown but well-formed id returns an empty slice", unknown.Reason);

            var built = PilotTraceResultBuilder.Build(unknown.Evidence, SyntheticPage.UnknownTraceId);
            log.Check(built?.StopReason == "NO_AUTHENTICATED_TRACE_ID",
                "an empty slice renders TRACE_STOPPED, never CONFIRMED", built?.StopReason);

            var requestsBefore = RequestCount(server);
            var malformed = await client.QueryInteractionAsync(SyntheticPage.MalformedTraceId);
            log.Check(malformed.Outcome == TraceOutcome.Stopped && malformed.Reason == "INVALID_TRACE_ID",
                "a malformed trace id is TRACE_STOPPED", malformed.Reason);
            log.Check(RequestCount(server) == requestsBefore, "a malformed trace id is never sent to the server");

            // Lock must make the client stop answering with a token.
            client.Lock();
            var afterLock = await client.CheckReadyAsync();
            log.Check(afterLock.Outcome == TraceOutcome.AuthRequired, "lock clears the token", afterLock.Reason);
            log.Check(!client.HasToken, "client reports no token after lock");
        }

        using (var client = new TraceServerClient(origin))
        {
            client.Unlock(SyntheticTraceServer.Token);
            trace.OversizedResponse = true;
            var result = await client.QueryInteractionAsync(SyntheticPage.TraceId);
            log.Check(result.Outcome == TraceOutcome.TooLarge,
                "a response over 1 MiB is refused", result.Reason);
            trace.OversizedResponse = false;
        }

        using (var client = new TraceServerClient(origin))
        {
            client.Unlock(SyntheticTraceServer.Token);
            trace.ForcedStopReason = "PILOT_EVIDENCE_REJECTED";
            var result = await client.QueryInteractionAsync(SyntheticPage.TraceId);
            log.Check(result.Outcome == TraceOutcome.Stopped && result.Reason == "PILOT_EVIDENCE_REJECTED",
                "a server refusal is surfaced with its exact code", result.Reason);
            trace.ForcedStopReason = null;
        }

        // BANK HOTFIX 010: runtime locator endpoint.
        using (var client = new TraceServerClient(origin))
        {
            client.Unlock(SyntheticTraceServer.Token);
            var (ok, set) = await client.GetUiBindingsAsync();
            log.Check(ok.Outcome == TraceOutcome.Ready && set.Count == 2, "[ui-bindings] valid locators accepted", set.Count.ToString());
            log.Check(!set.Json.Contains("schemaVersion", StringComparison.Ordinal), "[ui-bindings] only allow-listed fields reach the page");

            trace.UiBindingsNotFound = true;
            var (old, empty) = await client.GetUiBindingsAsync();
            log.Check(old.Outcome == TraceOutcome.Ready && empty.Count == 0, "[ui-bindings] a server without the endpoint means no locators");
            trace.UiBindingsNotFound = false;

            trace.UiBindingsStopReason = "SOURCE_CHANGED_AFTER_SNAPSHOT";
            var (stopped, _) = await client.GetUiBindingsAsync();
            log.Check(stopped.Outcome == TraceOutcome.Stopped && stopped.Reason == "SOURCE_CHANGED_AFTER_SNAPSHOT",
                "[ui-bindings] changed source blocks arming with the exact code", stopped.Reason);
            trace.UiBindingsStopReason = null;

            var valid = SyntheticTraceServer.UiBindings();
            foreach (var (label, body) in new[]
            {
                ("script path traversal", valid.Replace("\"js/account.js\"", "\"js/../account.js\"")),
                ("unknown locator kind", valid.Replace("\"ELEMENT_ID\"", "\"CSS_SELECTOR\"")),
                ("id attribute mismatch", valid.Replace("\"id\":\"btnHistory\",\"type\"", "\"id\":\"other\",\"type\"")),
                ("unexpected attribute", valid.Replace("\"type\":\"button\"},\"id\"", "\"type\":\"button\",\"class\":\"x\"},\"id\"")),
                ("bad trace id", valid.Replace(SyntheticPage.RazorTraceId, "NOT-A-TRACE-ID")),
                ("duplicate trace id", valid.Replace(SyntheticPage.RazorOnclickTraceId, SyntheticPage.RazorTraceId)),
                ("bad sha", valid.Replace(SyntheticPage.AccountScriptSha256, "abc"))
            })
            {
                trace.UiBindingsBody = body;
                var (refused, none) = await client.GetUiBindingsAsync();
                log.Check(refused.Outcome == TraceOutcome.Stopped && refused.Reason == "MALFORMED_UI_BINDINGS" && none.Count == 0,
                    $"[ui-bindings] refused: {label}", refused.Reason);
            }
            trace.UiBindingsBody = null;
        }

        // A port with nothing listening: the browser must say so, not hang or guess.
        using (var client = new TraceServerClient(new Uri("http://127.0.0.1:1/")))
        {
            client.Unlock(SyntheticTraceServer.Token);
            var result = await client.CheckReadyAsync();
            log.Check(result.Outcome == TraceOutcome.Unavailable, "server unavailable is reported", result.Reason);
        }

        log.Check(!log.Everything.Contains(SyntheticTraceServer.Token, StringComparison.Ordinal),
            "token never appears in test output");
    }

    // A2 B3 host validator probes (from the independent audit). Streams are built from the closure's
    // documented grammar with a valid ack; expectations are the auditor's.
    private static void AuditB3HostTests(TestLog log)
    {
        log.Section("[B3-HOST] ExecutionAuthority independent probes");
        var capability = HostCapability.CreateForTest();
        const string Doc = "fedcba9876543210fedcba9876543210";
        ExecutionProvenance Stream(IEnumerable<string> bodies, bool requireTrusted = true, int epoch = 0, Action<ExecutionAuthority, Func<string, string>>? extra = null)
        {
            var authority = ExecutionAuthority.Create(capability, requireTrusted);
            var key = authority.ArmKeyForScript;
            var ack = $"ACK|{Doc}|{epoch}|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{Doc}|{epoch}|TXCE")}";
            authority.AcceptAck(ack);
            var sequence = 0;
            string Message(string body) => $"TRACEX1|{authority.ArmId}|{key}|{Doc}|{epoch}|{++sequence}|{body}";
            foreach (var body in bodies) authority.OnMessage(Message(body));
            extra?.Invoke(authority, Message);
            return authority.Evaluate();
        }
        void Show(string name, ExecutionProvenance result) =>
            log.Write($"B3HOST {name}: state={result.State} execution={result.RuntimeHandlerExecution} linked={string.Join(",", result.LinkedRegistrations)} reasons={string.Join(",", result.Reasons)}");
        const string S1 = "SENTINEL|1|1|click";
        const string Root = "ROOT|1|1|click|1|0|6|0|ELEMENT|strong|1|1|1";
        const string Bind = "BIND|1|1|click|1|1|1|1";
        static string Exec(int id, string lifecycle = "ACTIVE", int registration = 7, string link = "LINKED_EXACT", int instance = 1, int dispatch = 1, int identity = 1) =>
            $"EXEC|1|{id}|{dispatch}|{(link == "LINKED_EXACT" ? registration : 0)}|{(link == "LINKED_EXACT" ? "0" : "-1")}|{link}|{(link == "LINKED_EXACT" ? 1 : 0)}|AT_TARGET|{(link == "LINKED_EXACT" ? lifecycle : "-")}|1|{identity}|{instance}";
        static string Seal(int executions, int root, string reasons = "APPLICATION_HANDLER_IDENTITY_UNVERIFIED", int dispatches = 1, int depth = 0) =>
            $"SEAL|1|SEALED|{executions}|{dispatches}|{root}|0|{depth}|9|{reasons}";

        var baseline = Stream([S1, Root, Bind, Exec(1), Seal(1, 1)]);
        Show("baseline", baseline);
        log.Check(baseline.RuntimeHandlerExecution == "CONFIRMED" && baseline.LinkedRegistrations.SequenceEqual([7]), "B3 host baseline stream is CONFIRMED (harness sanity)");

        // 1. Lifecycle states the closure never marks exact: does the host re-derive?
        foreach (var lifecycle in new[] { "UNVERIFIED_DOCUMENT_RESET", "UNVERIFIED_CROSS_REALM", "UNVERIFIED_REMOVAL", "UNVERIFIED_DUPLICATE_LIFECYCLE", "UNVERIFIED_ONCE_LIFECYCLE" })
            Show("exact-with-" + lifecycle, Stream([S1, Root, Bind, Exec(1, lifecycle), Seal(1, 1)]));
        // 2. Reasons the closure reports for record/native divergence.
        foreach (var reason in new[] { "CROSS_REALM_EVENTTARGET_UNVERIFIED", "DOCUMENT_RESET_OBSERVED", "LIFECYCLE_UNCERTAIN_AT_EXECUTION", "FRAME_EXECUTIONS_NOT_CORRELATED" })
            Show("seal-reason-" + reason, Stream([S1, Root, Bind, Exec(1), Seal(1, 1, "APPLICATION_HANDLER_IDENTITY_UNVERIFIED," + reason)]));

        // 3. SENTINEL monotonicity, gaps and identity/type binding.
        var gap = Stream(["SENTINEL|1|1|mousedown", "SENTINEL|2|5|click", Root.Replace("|1|1|click|1|0|6|0|ELEMENT|strong|1|1|1", "|1|1|click|1|0|6|0|ELEMENT|strong|1|2|5", StringComparison.Ordinal),
            "BIND|1|1|click|1|1|2|5", Exec(1, identity: 2, instance: 5), Seal(1, 1)]);
        Show("sentinel-gap", gap);
        log.Check(gap.RuntimeHandlerExecution == "CONFIRMED", "B3 host: skipped occurrences are allowed (documented)", gap.State);
        void Closed(string name, ExecutionProvenance result) { Show(name, result); log.Check(result.RuntimeHandlerExecution != "CONFIRMED", "B3 host fails closed: " + name, result.State); }
        Closed("sentinel-repeat", Stream([S1, S1, Root, Bind, Exec(1), Seal(1, 1)]));
        Closed("sentinel-reorder", Stream(["SENTINEL|1|2|click", S1, Root, Bind, Exec(1), Seal(1, 1)]));
        Closed("sentinel-identity-retyped", Stream([S1, "SENTINEL|1|2|mousedown", Root, Bind, Exec(1), Seal(1, 1)]));
        Closed("sentinel-identity-zero", Stream(["SENTINEL|0|1|click", Root, Bind, Exec(1), Seal(1, 1)]));
        Closed("sentinel-over-bound", Stream(["SENTINEL|1|1000001|click", Root, Bind, Exec(1), Seal(1, 1)]));
        Closed("sentinel-page-text-type", Stream(["SENTINEL|1|1|click<b>", Root, Bind, Exec(1), Seal(1, 1)]));
        Closed("root-unannounced-occurrence", Stream([Root, Bind, Exec(1), Seal(1, 1)]));
        Closed("root-occurrence-zero", Stream(["ROOT|1|1|click|1|0|6|0|ELEMENT|strong|1|0|0", "BIND|1|1|click|1|1|0|0", Exec(1, identity: 0, instance: 0), Seal(1, 1)]));
        Closed("root-identity-mismatch", Stream([S1, "SENTINEL|2|2|click", "ROOT|1|1|click|1|0|6|0|ELEMENT|strong|1|1|2", Bind, Exec(1), Seal(1, 1)]));
        Closed("bind-other-occurrence", Stream([S1, "SENTINEL|1|2|click", Root, "BIND|1|1|click|1|1|1|2", Exec(1), Seal(1, 1)]));
        Closed("exec-later-occurrence-same-event", Stream([S1, Root, Bind, "SENTINEL|1|2|click", Exec(1, instance: 2), Seal(1, 1)]));
        Closed("exec-occurrence-before-bind-reuse", Stream([S1, Root, "SENTINEL|1|2|click", Bind, Exec(1, instance: 2), Seal(1, 1)]));
        Closed("root-reuses-other-tree-occurrence", Stream([S1, Root, "ROOT|2|1|click|1|0|6|0|ELEMENT|strong|1|1|1", "BIND|2|1|click|1|1|1|1", "EXEC|2|1|1|7|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1|1|1", "SEAL|2|SEALED|1|1|1|0|0|9|-"]));
        Closed("child-dispatch-root-occurrence", Stream([S1, Root, Bind, Exec(1), "DISPATCH|1|2|1|1|1|click|0|3|1|1", Seal(1, 1, dispatches: 2, depth: 1)]));
        Closed("child-dispatch-older-occurrence", Stream(["SENTINEL|2|1|foo", "SENTINEL|1|2|click", "ROOT|1|1|click|1|0|6|0|ELEMENT|strong|1|1|2", "BIND|1|1|click|1|1|1|2",
            "EXEC|1|1|1|7|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1|1|2", "DISPATCH|1|2|1|1|1|foo|0|3|2|1", Seal(1, 1, dispatches: 2, depth: 1)]));
        Closed("exec-unbound-tree-after-bind", Stream([S1, Root, "SENTINEL|2|2|click", "ROOT|2|1|click|1|0|6|0|ELEMENT|strong|1|2|2", "BIND|2|1|click|1|1|2|2", Exec(1), "SEAL|2|SEALED|0|1|0|0|0|9|-"]));
        Closed("root-after-bind", Stream([S1, Root, Bind, "SENTINEL|2|2|click", "ROOT|2|1|click|1|0|6|0|ELEMENT|strong|1|2|2", Exec(1), Seal(1, 1)]));
        Closed("replayed-sequence", Stream([S1, Root, Bind], extra: (authority, _) =>
        {
            authority.OnMessage($"TRACEX1|{authority.ArmId}|{authority.ArmKeyForScript}|{Doc}|0|3|{Bind}");
            authority.OnMessage($"TRACEX1|{authority.ArmId}|{authority.ArmKeyForScript}|{Doc}|0|4|{Exec(1)}");
            authority.OnMessage($"TRACEX1|{authority.ArmId}|{authority.ArmKeyForScript}|{Doc}|0|5|{Seal(1, 1)}");
        }));
        Closed("message-after-seal", Stream([S1, Root, Bind, Exec(1), Seal(1, 1), "SENTINEL|1|2|click"]));
        Closed("untrusted-root-trusted-arm", Stream([S1, Root.Replace("|click|1|0|", "|click|0|0|", StringComparison.Ordinal), "BIND|1|1|click|0|1|1|1", Exec(1), Seal(1, 1)]));
        Closed("exact-two-candidates", Stream([S1, Root, Bind, Exec(1).Replace("|LINKED_EXACT|1|", "|LINKED_EXACT|2|", StringComparison.Ordinal), Seal(1, 1)]));
        Closed("exact-registration-zero", Stream([S1, Root, Bind, Exec(1).Replace("EXEC|1|1|1|7|", "EXEC|1|1|1|0|", StringComparison.Ordinal), Seal(1, 1)]));
        Closed("seal-count-mismatch", Stream([S1, Root, Bind, Exec(1), Seal(2, 2)]));
        Closed("nested-root", Stream([S1, Root.Replace("|click|1|0|6|", "|click|1|1|6|", StringComparison.Ordinal), Bind, Exec(1), Seal(1, 1)]));
        foreach (var reason in new[] { "UNVERIFIED_EARLY_SENTINEL", "UNVERIFIED_DISPATCH_PATH", "UNVERIFIED_LISTENER_INVOCATION", "DISPATCH_OCCURRENCE_LIMIT", "EXECUTION_MESSAGE_LIMIT", "REGISTRY_INCOMPLETE" })
            Closed("seal-reason-" + reason, Stream([S1, Root, Bind, Exec(1), Seal(1, 1, "APPLICATION_HANDLER_IDENTITY_UNVERIFIED," + reason)]));
        Closed("leading-zero-instance", Stream(["SENTINEL|1|01|click", Root, Bind, Exec(1), Seal(1, 1)]));
        Closed("epoch-message", Stream([S1, Root, Bind, Exec(1), "EPOCH|1", Seal(1, 1)]));

        // 4. requireTrusted=false (self-test only): synthetic root.
        Show("synthetic-arm-untrusted-root", Stream([S1, Root.Replace("|click|1|0|", "|click|0|0|", StringComparison.Ordinal), "BIND|1|1|click|0|1|1|1", Exec(1), Seal(1, 1)], requireTrusted: false));
    }

    private static int RequestCount(LoopbackHttpServer server)
    {
        lock (server.Requests) return server.Requests.Count;
    }
}
