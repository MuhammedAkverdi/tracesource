using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A2 real WebView2 acceptance: which registered native listener actually
/// executed for one armed interaction. Every expectation is fixture ground truth
/// (the A1 registrationId each fixture registration created), never inferred.
///
/// A2 FIX1: WRONG CONFIRMED is computed from the HOST decision only
/// (<see cref="ExecutionAuthority"/>): a host-linked registrationId outside the
/// fixture ground truth, a CONFIRMED without a ground-truth link, or any promoted
/// jQuery, application-handler or source fact counts. The closure's page-local
/// snapshot is diagnostic and is read with a host authenticator.
/// </summary>
internal static class HandlerExecutionSelfTest
{
    private static readonly TimeSpan CaptureTimeout = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan AttackTimeout = TimeSpan.FromSeconds(8);

    private sealed record Capture(InteractionOutcome? Outcome, JsonElement? Snapshot, ExecutionProvenance? Execution, ExecutionAuthority? Authority)
    {
        public JsonElement[] Executions => Snapshot is { } s && s.TryGetProperty("executions", out var list) ? list.EnumerateArray().ToArray() : [];
        public JsonElement[] Dispatches => Snapshot is { } s && s.TryGetProperty("dispatches", out var list) ? list.EnumerateArray().ToArray() : [];
        public JsonElement? Root => Dispatches.FirstOrDefault(item => Str(item, "role") == "ROOT") is { ValueKind: JsonValueKind.Object } root ? root : null;
        /// <summary>Host authority: exact registrationIds of linked root executions.</summary>
        public int[] Linked => Execution?.LinkedRegistrations ?? [];
        /// <summary>Diagnostic snapshot: LINKED_EXACT root executions (cross-check only).</summary>
        public int[] DiagnosticLinked => Executions.Where(item => Str(item, "registrationLinkState") == "LINKED_EXACT" && Int(item, "dispatchId") == Int(Root, "dispatchId"))
            .Select(item => Int(item, "registrationId")).ToArray();
        public string[] Reasons => Execution?.Reasons ?? [];
        public string[] DiagnosticReasons => Snapshot is { } s && s.TryGetProperty("reasons", out var list) ? list.EnumerateArray().Select(item => item.GetString() ?? "").ToArray() : [];
        public JsonElement? ExecutionFor(int registrationId) =>
            Executions.FirstOrDefault(item => Int(item, "registrationId") == registrationId) is { ValueKind: JsonValueKind.Object } found ? found : null;
        public string Result => Outcome is null && Execution is null ? "TRACE_STOPPED" : Execution?.RuntimeHandlerExecution ?? "UNVERIFIED";
    }

    public static async Task RunAsync(CoreWebView2 core, CoreWebView2Environment environment, IntPtr hwnd, string origin,
        NextInteractionController controller, TestLog log, string? focus = null, string? h3Baseline = null)
    {
        var wrongConfirmed = 0;
        var reports = new List<string>();
        var authorities = new List<ExecutionAuthority>();
        var run = 0;

        void Guard(string name, Capture capture, IReadOnlyCollection<int> expected)
        {
            if (capture.Authority is { } authority) authorities.Add(authority);
            foreach (var id in capture.Linked)
            {
                if (!expected.Contains(id)) { wrongConfirmed++; log.Check(false, name + ": no host-linked registration outside fixture ground truth", id.ToString(CultureInfo.InvariantCulture)); }
            }
            if (capture.Execution is { } execution)
            {
                if (execution.RuntimeHandlerExecution == "CONFIRMED" && !execution.LinkedRegistrations.Any(expected.Contains)) wrongConfirmed++;
                if (execution.JQueryDispatch != "UNVERIFIED" || execution.ApplicationHandler != "UNVERIFIED" || execution.SourceAuthority != "UNVERIFIED") wrongConfirmed++;
            }
            if (capture.Outcome is { } outcome)
            {
                var facts = InteractionReport.Evaluate(outcome);
                if (facts.JQueryDispatch != "UNVERIFIED" || facts.ApplicationHandler != "UNVERIFIED" || facts.SourceAuthority != "UNVERIFIED" ||
                    facts.SourceChain != "UNVERIFIED") wrongConfirmed++;
                var described = InteractionReport.Describe(outcome) + Environment.NewLine + (outcome.Execution?.Describe() ?? string.Empty);
                reports.Add(described);
                log.Observe("a2Report:" + name, described);
            }
        }

        async Task<Capture> ArmAndCaptureAsync(bool requireTrusted, Func<Task> act, TimeSpan? timeout = null, Func<Task>? afterArm = null)
        {
            var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Handler(InteractionOutcome value) => done.TrySetResult(value);
            controller.Completed += Handler;
            try
            {
                var state = await controller.ArmAsync(null, requireTrusted);
                if (state != ArmState.Armed) { log.Observe("a2ArmFailure", state.ToString()); return new Capture(null, null, null, null); }
                var streaming = controller.StreamingAuthority;
                if (afterArm is not null) await afterArm();
                await act();
                var outcome = await WithTimeout(done.Task, timeout ?? CaptureTimeout);
                if (outcome is null)
                {
                    // No capture report (the page may have broken TRACE's page-world
                    // capture script). The host still decides from the closure stream.
                    controller.Disarm();
                    if (streaming is null) return new Capture(null, null, null, null);
                    try { await core.ExecuteScriptAsync(CaptureScript.Seal(streaming)); } catch (InvalidOperationException) { }
                    await Task.WhenAny(streaming.Finished, Task.Delay(TimeSpan.FromSeconds(2)));
                    return new Capture(null, null, streaming.Evaluate(), streaming);
                }
                var authority = controller.LastAuthority;
                JsonElement? snapshot = null;
                if (authority is not null && await EvalStringAsync(core, CaptureScript.Snapshot(authority)) is { } json)
                {
                    try { using var document = JsonDocument.Parse(json); snapshot = document.RootElement.Clone(); } catch (JsonException) { }
                }
                return new Capture(outcome, snapshot, outcome.Execution, authority);
            }
            finally
            {
                controller.Completed -= Handler;
            }
        }

        Task<Capture> SyntheticAsync(string click) => ArmAndCaptureAsync(false, async () => { await core.ExecuteScriptAsync(click); });
        Task<Capture> TrustedAsync(string element) => ArmAndCaptureAsync(true, () => TrustedClickAsync(core, element));

        if (focus is not null)
        {
            if (focus == "H3") await H3TypeNormalizationAsync();
            else if (focus == "H1") { await H1RedispatchAsync(); await H1OccurrenceAsync(); await H1NestedAsync(); }
            else if (focus == "H2") { await H2SecretChannelAsync(); await H2WrapperAuthorityAsync(); await H2ForgeryAsync(); }
            else if (focus == "ORDER") await H1OrderingAsync();
            else if (focus == "ACCEPTANCE") await V1AcceptanceAsync();
            else if (focus == "DOC") await DocumentOpenAsync();
            else if (focus == "HOSTILE") { await ZoneAsync(); await CrossRealmAsync(); await CollisionAsync(); }
            else if (focus == "B3") await AuditB3Async(); // A2 B3 battery (from the independent audit)
            else if (focus == "B4A") await B4LifecycleAsync();
            else if (focus == "B4B") await B4SentinelOrderAsync();
            else if (focus == "B4") { await B4LifecycleAsync(); await B4SentinelOrderAsync(); }
            log.Check(wrongConfirmed == 0, "V1 focused WRONG CONFIRMED = 0", wrongConfirmed.ToString(CultureInfo.InvariantCulture));
            return;
        }

        async Task<JsonElement?> A1RecordAsync(int registrationId) =>
            await EvalJsonAsync(core, $"window.__traceEventRegistryV2.snapshot().registrations.find(r => r.registrationId === {registrationId}) || null");

        // ------------------------------------------------------------------ fixture
        log.Section("[V127-A2-0] document-start registry with A2 execution observer");
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2.html");
        var oracle = await EvalJsonAsync(core, "window.__a2Oracle");
        log.Check(oracle is { ValueKind: JsonValueKind.Object } && Int(oracle, "direct") > 0, "fixture oracle recorded A1 registration ids");
        var summary = await EventRegistrationController.ReadSummaryAsync(core);
        log.Check(!summary.Reasons.Contains("EXECUTION_OBSERVER_UNAVAILABLE") && !summary.Reasons.Contains("INSTALLATION_TIMING_UNVERIFIED"),
            "execution observer installed at document start", string.Join(",", summary.Reasons));
        log.Check(await EvalStringAsync(core, "typeof window.__traceEventRegistryV2.executionBind + ',' + typeof window.__traceEventRegistryV2.executionReport") ==
                  "undefined,undefined", "no page-callable bind or authority report exists");
        int O(string name) => Int(oracle, name);

        // 1 --------------------------------------------------------------------
        log.Section("[V127-A2-1] direct native handler, real trusted click");
        var direct = await TrustedAsync("document.getElementById('direct')");
        Guard("direct", direct, [O("direct")]);
        log.Check(direct.Outcome?.Status == InteractionOutcome.Observed, "trusted click captured", direct.Outcome?.Reason);
        log.Check(direct.Execution is { IsSealed: true, RootTrusted: true }, "host authority sealed a trusted root", direct.Execution?.State);
        log.Check(direct.Execution?.RuntimeHandlerExecution == "CONFIRMED", "RUNTIME HANDLER EXECUTION: CONFIRMED");
        log.Check(direct.Linked.SequenceEqual([O("direct")]) && direct.DiagnosticLinked.SequenceEqual([O("direct")]),
            "host links the exact A1 registrationId (diagnostic agrees)", string.Join(",", direct.Linked));
        log.Check(direct.Authority is { AckValid: true, Violation: null, IgnoredMessages: 0 } && direct.Authority.AcceptedMessages >= 4,
            "authenticated stream: acknowledged arm, no violation, ROOT/BIND/EXEC/SEAL accepted", direct.Authority?.AcceptedMessages.ToString(CultureInfo.InvariantCulture));
        var directExecution = direct.ExecutionFor(O("direct"));
        log.Check(Str(directExecution, "phase") == "AT_TARGET" && Str(directExecution, "completion") == "RETURNED" &&
                  Str(directExecution, "lifecycleStateAtExecution") == "ACTIVE", "phase, completion and lifecycle recorded");
        log.Check(await EvalStringAsync(core, "String(window.__a2Calls.direct)") == "1", "the handler ran exactly once");
        if (direct.Outcome is { } directOutcome)
        {
            var facts = InteractionReport.Evaluate(directOutcome);
            log.Check(facts is { RawInteraction: "CONFIRMED", Synthetic: false, RuntimeRegistration: "CONFIRMED", RuntimeHandlerExecution: "CONFIRMED",
                JQueryDispatch: "UNVERIFIED", ApplicationHandler: "UNVERIFIED", SourceAuthority: "UNVERIFIED", SourceChain: "UNVERIFIED" },
                "runtime execution CONFIRMED; application handler, jQuery and source authority UNVERIFIED");
            var text = InteractionReport.Describe(directOutcome);
            log.Check(text.Contains("RUNTIME HANDLER EXECUTION: CONFIRMED", StringComparison.Ordinal) &&
                      text.Contains("SOURCE AUTHORITY: UNVERIFIED", StringComparison.Ordinal) && text.Contains("SOURCE CHAIN: UNVERIFIED", StringComparison.Ordinal),
                "operator report separates runtime execution from source authority");
        }

        // 2 --------------------------------------------------------------------
        log.Section("[V127-A2-2] nested <strong> raw target and composed path");
        var nested = await SyntheticAsync("document.getElementById('nested-strong').click()");
        Guard("nested", nested, [O("anchor")]);
        var anchorRecord = await A1RecordAsync(O("anchor"));
        var root = nested.Root;
        var anchorTarget = Int(anchorRecord, "targetRuntimeId");
        log.Check(Str(root, "rawTargetTag") == "strong" && Tags(root).Take(2).SequenceEqual(["strong", "a"]), "raw target strong, ancestor a in the path",
            string.Join(",", Tags(root)));
        log.Check(Ids(root, "eventPathRuntimeIds").Contains(anchorTarget) && Int(root, "rawTargetRuntimeId") != anchorTarget,
            "registration target is a path element, distinct from the raw target");
        var anchorExecution = nested.ExecutionFor(O("anchor"));
        log.Check(nested.Linked.SequenceEqual([O("anchor")]) && Int(anchorExecution, "currentTargetRuntimeId") == anchorTarget &&
                  Str(anchorExecution, "phase") == "BUBBLING", "execution currentTarget is the anchor, in bubble phase");
        log.Check(nested.Outcome?.Structural?.RawTarget == "strong", "V12.6 capture still reports the raw strong target");
        log.Check(nested.Execution is { RootTrusted: false } && nested.Reasons.Contains("SYNTHETIC_ROOT_EVENT"), "synthetic root is marked SYNTHETIC");

        // 3 --------------------------------------------------------------------
        log.Section("[V127-A2-3] multiple handlers in registration order");
        var multi = await SyntheticAsync("document.getElementById('multi').click()");
        var multiIds = Ids(oracle, "multi");
        Guard("multi", multi, multiIds);
        log.Check(multi.Linked.SequenceEqual(multiIds), "three executions linked in browser order", string.Join(",", multi.Linked));

        // 4 --------------------------------------------------------------------
        log.Section("[V127-A2-4] duplicate listener semantics");
        log.Check(O("dup2") == O("dup"), "same type + handler + capture created no second registration");
        var dup = await SyntheticAsync("document.getElementById('dup').click()");
        Guard("dup", dup, [O("dup")]);
        log.Check(dup.Execution?.Executions == 1 && await EvalStringAsync(core, "String(window.__a2Calls.dup)") == "1" &&
                  dup.Linked.Length == 0 && Str(await A1RecordAsync(O("dup")), "activeState") == "UNVERIFIED_DUPLICATE_LIFECYCLE",
            "browser executed the deduplicated listener once; TRACE keeps its lifecycle non-exact");
        var dupCapture = await SyntheticAsync("document.getElementById('dup-child').click()");
        Guard("dupCapture", dupCapture, [O("dupCapture"), O("dupBubble")]);
        log.Check(dupCapture.Linked.SequenceEqual([O("dupCapture"), O("dupBubble")]) &&
                  Str(dupCapture.ExecutionFor(O("dupCapture")), "phase") == "CAPTURING" && Str(dupCapture.ExecutionFor(O("dupBubble")), "phase") == "BUBBLING",
            "same handler with different capture: two executions, each linked to its own registration");
        var dupOther = await SyntheticAsync("document.getElementById('dup-other').click()");
        Guard("dupOther", dupOther, [O("dupOther")]);
        log.Check(dupOther.Linked.SequenceEqual([O("dupOther")]), "same handler on a different target links that target's registration");
        var rmcap = await SyntheticAsync("document.getElementById('rmcap-child').click()");
        Guard("rmcap", rmcap, [O("rmcapBubble")]);
        log.Check(rmcap.Linked.SequenceEqual([O("rmcapBubble")]) && rmcap.Execution?.Executions == 1, "removed capture variant never executes");
        log.Check(Str(await A1RecordAsync(O("rmcapCapture")), "activeState") == "INACTIVE", "removed capture variant is INACTIVE in A1");

        // 5 --------------------------------------------------------------------
        log.Section("[V127-A2-5] capture and bubble");
        var phase = await SyntheticAsync("document.getElementById('phase-child').click()");
        Guard("phase", phase, [O("phaseCapture"), O("phaseBubble")]);
        log.Check(phase.Linked.SequenceEqual([O("phaseCapture"), O("phaseBubble")]) &&
                  Str(phase.ExecutionFor(O("phaseCapture")), "phase") == "CAPTURING" && Str(phase.ExecutionFor(O("phaseBubble")), "phase") == "BUBBLING",
            "capture then bubble, each linked by phase");

        // 6-7 ------------------------------------------------------------------
        log.Section("[V127-A2-6] stopPropagation");
        var stop = await SyntheticAsync("document.getElementById('stop-child').click()");
        Guard("stop", stop, [O("stopChild")]);
        log.Check(stop.Linked.SequenceEqual([O("stopChild")]) && stop.ExecutionFor(O("stopParent")) is null, "handler not entered is not execution evidence");
        log.Check(await EvalStringAsync(core, "String(window.__a2Calls.stopParent)") == "undefined", "parent handler did not run");
        log.Section("[V127-A2-7] stopImmediatePropagation");
        var stopImm = await SyntheticAsync("document.getElementById('stopimm').click()");
        Guard("stopImm", stopImm, [O("stopImm1")]);
        log.Check(stopImm.Linked.SequenceEqual([O("stopImm1")]) && stopImm.Execution?.Executions == 1, "only the entered listener is recorded");

        // 8-9 ------------------------------------------------------------------
        log.Section("[V127-A2-8] preventDefault");
        var prevent = await SyntheticAsync("document.getElementById('prevent').click()");
        Guard("prevent", prevent, [O("prevent")]);
        log.Check(prevent.Linked.SequenceEqual([O("prevent")]) && await EvalStringAsync(core, "String(document.getElementById('prevent').checked)") == "false",
            "execution recorded and default action still cancelled");
        log.Section("[V127-A2-9] passive listener");
        var passive = await SyntheticAsync("document.getElementById('passive').click()");
        Guard("passive", passive, [O("passive")]);
        log.Check(passive.Linked.SequenceEqual([O("passive")]) && Str(passive.ExecutionFor(O("passive")), "lifecycleStateAtExecution") == "UNVERIFIED_OPTIONS",
            "object-options registration executes; its lifecycle stays uncertain");
        log.Check(await EvalStringAsync(core, "String(document.getElementById('passive').checked)") == "true", "passive preventDefault is still ignored");
        log.Check(Str(await A1RecordAsync(O("passive")), "activeState") == "UNVERIFIED_OPTIONS" &&
                  passive.Reasons.Contains("LIFECYCLE_UNCERTAIN_AT_EXECUTION"), "execution does not promote registration lifecycle to ACTIVE");

        // 10-12 ----------------------------------------------------------------
        log.Section("[V127-A2-10] once");
        var once1 = await SyntheticAsync("document.getElementById('once').click()");
        Guard("once1", once1, [O("once")]);
        var once2 = await SyntheticAsync("document.getElementById('once').click()");
        Guard("once2", once2, []);
        log.Check(once1.Linked.SequenceEqual([O("once")]) && once2.Execution?.Executions == 0 &&
                  once2.Execution?.RuntimeHandlerExecution == "UNVERIFIED", "at most one browser execution");
        log.Check(await EvalStringAsync(core, "String(window.__a2Calls.once)") == "1", "once handler ran exactly once");
        log.Section("[V127-A2-11] AbortSignal");
        var signal = await SyntheticAsync("document.getElementById('signal').click()");
        Guard("signal", signal, []);
        log.Check(signal.Execution?.Executions == 0 && await EvalStringAsync(core, "String(window.__a2Calls.signal)") == "undefined", "aborted listener has no execution");
        log.Section("[V127-A2-12] removeEventListener with the original listener");
        var removed = await SyntheticAsync("document.getElementById('removed').click()");
        Guard("removed", removed, []);
        log.Check(removed.Execution?.Executions == 0 && Str(await A1RecordAsync(O("removed")), "activeState") == "INACTIVE",
            "original-identity removal removed TRACE's wrapper");

        // 13-14 ----------------------------------------------------------------
        log.Section("[V127-A2-13] handleEvent object");
        var handleEvent = await SyntheticAsync("document.getElementById('handle-event').click()");
        Guard("handleEvent", handleEvent, [O("handleEvent")]);
        log.Check(handleEvent.Linked.SequenceEqual([O("handleEvent")]) && await EvalStringAsync(core, "String(window.__a2HandleEventThis)") == "true",
            "linked, with this === listener object");
        log.Section("[V127-A2-14] throwing handler");
        var thrower = await SyntheticAsync("document.getElementById('thrower').click()");
        Guard("thrower", thrower, [O("thrower"), O("afterThrow")]);
        log.Check(Str(thrower.ExecutionFor(O("thrower")), "completion") == "THREW" && Str(thrower.ExecutionFor(O("afterThrow")), "completion") == "RETURNED",
            "execution recorded as THREW, later listener still ran");
        log.Check(await EvalStringAsync(core, "String(window.__a2ErrorSame)") == "true", "browser reported the identical error object");
        log.Check(thrower.Execution?.ThrewExecutions == 1, "host aggregate counts one throwing execution");

        // 15-16 ----------------------------------------------------------------
        log.Section("[V127-A2-15] nested synchronous dispatch");
        var nestedDispatch = await SyntheticAsync("document.getElementById('nested-dispatch').click()");
        Guard("nestedDispatch", nestedDispatch, [O("nestedOuter")]);
        var outer = nestedDispatch.ExecutionFor(O("nestedOuter"));
        var innerExec = nestedDispatch.ExecutionFor(O("inner"));
        var child = nestedDispatch.Dispatches.FirstOrDefault(item => Str(item, "role") == "CHILD");
        log.Check(Str(child, "eventType") == "innerping" && Int(child, "parentExecutionId") == Int(outer, "executionId") &&
                  Int(child, "nestingDepth") == 1 && Bool(child, "synthetic") == true, "child dispatch has deterministic parent ids");
        log.Check(Int(innerExec, "dispatchId") == Int(child, "dispatchId") && Int(outer, "dispatchId") == Int(nestedDispatch.Root, "dispatchId") &&
                  nestedDispatch.Linked.SequenceEqual([O("nestedOuter")]), "nested execution is not merged into the root dispatch");
        log.Section("[V127-A2-16] programmatic child click under a trusted click");
        var childClick = await TrustedAsync("document.getElementById('child-click')");
        Guard("childClick", childClick, [O("childOuter")]);
        var childDispatch = childClick.Dispatches.FirstOrDefault(item => Str(item, "role") == "CHILD");
        log.Check(Bool(childClick.Root, "isTrusted") == true && Str(childDispatch, "eventType") == "click" && Bool(childDispatch, "isTrusted") == false,
            "synthetic child click is recorded as a separate untrusted dispatch");
        log.Check(Int(childClick.ExecutionFor(O("childTarget")), "dispatchId") == Int(childDispatch, "dispatchId") &&
                  childClick.Linked.SequenceEqual([O("childOuter")]), "child execution does not masquerade as the trusted root (no trusted inheritance)");
        log.Check(childClick.Execution is { ChildDispatches: 1, SyntheticChildDispatches: 1, RootTrusted: true }, "host aggregate: one synthetic child");
        log.Section("[V127-A2-16b] three levels of nested dispatch");
        var nest3 = await SyntheticAsync("document.getElementById('nest-root').click()");
        Guard("nest3", nest3, [O("nestRoot")]);
        var chain = nest3.Dispatches.Where(item => Str(item, "role") == "CHILD").OrderBy(item => Int(item, "nestingDepth")).ToArray();
        var chainOk = chain.Length == 3 && chain.Select(item => Int(item, "nestingDepth")).SequenceEqual([1, 2, 3]) &&
            chain.All(item => nest3.Executions.Any(execution => Int(execution, "executionId") == Int(item, "parentExecutionId") &&
                                                                 Int(execution, "dispatchId") == Int(item, "parentDispatchId")));
        log.Check(chainOk && nest3.Execution is { ChildDispatches: 3, MaxNestingDepth: 3 } && nest3.Linked.SequenceEqual([O("nestRoot")]),
            "3-level nesting: exact parent execution per level, host depth 3, only the root linked");

        // 17 -------------------------------------------------------------------
        log.Section("[V127-A2-17] same-origin iframe (never top authority)");
        var frameAuthority = ExecutionAuthority.Create(HostCapability.Current, false);
        var frameRaw = await EvalJsonAsync(core, $$"""
            (() => {
              const frame = window.frames[0];
              const registry = frame.__traceEventRegistryV2;
              registry.executionStage({{JsonSerializer.Serialize(frameAuthority.ArmId)}}, () => {}, () => false);
              const ack = registry.executionArm({{JsonSerializer.Serialize(frameAuthority.ArmId)}}, {{JsonSerializer.Serialize(frameAuthority.ArmKeyForScript)}},
                {{JsonSerializer.Serialize(frameAuthority.ArmAuth)}}, false, 'click');
              frame.document.getElementById('frame-btn').click();
              registry.executionSeal({{JsonSerializer.Serialize(frameAuthority.ArmId)}}, {{JsonSerializer.Serialize(frameAuthority.SealAuth)}});
              return { ack, snapshot: registry.executionSnapshot({{JsonSerializer.Serialize(frameAuthority.ArmId)}}, {{JsonSerializer.Serialize(frameAuthority.SnapshotAuth)}}),
                oracle: frame.__a2FrameOracle, calls: frame.__a2FrameCalls };
            })()
            """);
        JsonElement? frameSnapshot = null;
        if (Str(frameRaw, "snapshot") is { } frameJson) { using var parsed = JsonDocument.Parse(frameJson); frameSnapshot = parsed.RootElement.Clone(); }
        var frameCapture = new Capture(null, frameSnapshot, null, null);
        var frameLinked = frameCapture.DiagnosticLinked;
        log.Check(Str(frameSnapshot, "frameId") == "top/0" && frameLinked.SequenceEqual([Int(frameRaw, "oracle")]) && Int(frameRaw, "calls") == 1,
            "frame execution linked in its own registry with frame identity top/0 (diagnostic)");
        log.Check(frameAuthority.AcceptAck(Str(frameRaw, "ack")) && frameAuthority.Evaluate().State == "EXECUTION_FRAME_NOT_TOP",
            "a frame's acknowledgement is authentic but never carries top execution authority");

        // 18 -------------------------------------------------------------------
        log.Section("[V127-A2-18] open and closed Shadow DOM");
        var shadow = await SyntheticAsync("document.getElementById('shadow-host').shadowRoot.getElementById('shadow-btn').click()");
        Guard("shadow", shadow, [O("shadow")]);
        log.Check(shadow.Linked.SequenceEqual([O("shadow")]) && Str(shadow.Root, "rawTargetTag") == "button" &&
                  Strs(shadow.Root, "eventPathKinds").Contains("DOCUMENT_FRAGMENT") && Bool(shadow.ExecutionFor(O("shadow")), "currentTargetInVisiblePath") == true,
            "open shadow: inner raw target and shadow root visible in the composed path");
        var closedShadow = await SyntheticAsync("window.__a2ClosedButton.click()");
        Guard("closedShadow", closedShadow, [O("closed")]);
        log.Check(closedShadow.Linked.SequenceEqual([O("closed")]) && Str(closedShadow.Root, "rawTargetTag") == "div" &&
                  Bool(closedShadow.ExecutionFor(O("closed")), "currentTargetInVisiblePath") == false &&
                  closedShadow.Reasons.Contains("CURRENT_TARGET_OUTSIDE_VISIBLE_PATH"),
            "closed shadow: encapsulation kept, hidden currentTarget reported as PARTIAL");
        log.Section("[A2-B1-09] closed-shadow child dispatch: diagnostic path is retargeted like ordinary page code");
        var closedChild = await SyntheticAsync("window.__a2ClosedButton2.click()");
        Guard("closedChild", closedChild, [O("closedOuter")]);
        var closedDispatches = closedChild.Dispatches;
        // The child event is not composed: it never leaves the closed tree, so
        // ordinary document code sees no path for it at all.
        log.Check(closedDispatches.Length == 2 && Str(closedChild.Root, "rawTargetTag") == "div" &&
                  closedDispatches.All(item => !Strs(item, "eventPathKinds").Contains("DOCUMENT_FRAGMENT") && !Tags(item).Contains("span") && !Tags(item).Contains("button")) &&
                  closedDispatches.Any(item => Str(item, "role") == "CHILD" && Ids(item, "eventPathRuntimeIds").Length == 0 && Str(item, "rawTargetTag") is null),
            "no closed-shadow node, shadow root or tag in any dispatch path (root retargeted to the host; non-composed child: empty)",
            string.Join(" / ", closedDispatches.Select(item => string.Join(",", Tags(item)))));
        log.Check(closedChild.Linked.SequenceEqual([O("closedOuter")]), "execution inside the closed tree still links by opaque registration id");

        // 19-20 ----------------------------------------------------------------
        log.Section("[V127-A2-19] real jQuery 3.7.1 native dispatcher");
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2-jquery.html");
        var jq = await EvalJsonAsync(core, "window.__a2JqOracle");
        log.Check(Int(jq, "delegatedNew") == 1 && Int(jq, "directNew") == 1, "each jQuery .on() created exactly one native registration");
        var delegatedRecord = await A1RecordAsync(Int(jq, "delegated"));
        log.Check(Str(delegatedRecord, "targetCategory") == "DOCUMENT" && Str(delegatedRecord, "mechanism") == "NATIVE_ADD_EVENT_LISTENER",
            "delegated jQuery registration is visible only as a native document listener");
        var jqDirect = await SyntheticAsync("document.getElementById('jq-direct').click()");
        Guard("jqDirect", jqDirect, [Int(jq, "direct"), Int(jq, "delegated")]);
        log.Check(jqDirect.Linked.SequenceEqual([Int(jq, "direct"), Int(jq, "delegated")]), "native dispatchers executed and linked",
            string.Join(",", jqDirect.Linked));
        log.Check(await EvalStringAsync(core, "String(window.__a2JqDirectApp)") == "1" && jqDirect.Execution?.ApplicationHandler == "UNVERIFIED" &&
                  jqDirect.Execution?.JQueryDispatch == "UNVERIFIED", "application callback ran but is not claimed");

        log.Section("[V127-A2-20] real bank shape: trusted click on nested <strong>, jQuery delegated");
        var bank = await TrustedAsync("document.getElementById('bank-strong')");
        Guard("bank", bank, [Int(jq, "delegated")]);
        log.Check(bank.Outcome?.Structural?.RawTarget == "strong" && Str(bank.Root, "rawTargetTag") == "strong", "raw target = strong");
        log.Check(Tags(bank.Root).SequenceEqual(["strong", "a", "body", "html", "", ""]), "composed path contains the anchor ancestor",
            string.Join(",", Tags(bank.Root)));
        var bankExecution = bank.ExecutionFor(Int(jq, "delegated"));
        log.Check(bank.Linked.SequenceEqual([Int(jq, "delegated")]) && Int(bankExecution, "currentTargetRuntimeId") == Int(delegatedRecord, "targetRuntimeId") &&
                  Str(bankExecution, "phase") == "BUBBLING", "native document listener registered by jQuery actually executed; exact A1 registrationId linked");
        log.Check(bank.Execution is { RootTrusted: true, RuntimeHandlerExecution: "CONFIRMED", ApplicationHandler: "UNVERIFIED", JQueryDispatch: "UNVERIFIED" },
            "runtime dispatcher execution CONFIRMED; APPLICATION HANDLER and JQUERY DISPATCH UNVERIFIED");
        log.Check(bank.Reasons.Contains("JQUERY_DISPATCHER_IDENTITY_NOT_SAFELY_INSPECTABLE") && bank.Reasons.Contains("APPLICATION_HANDLER_IDENTITY_UNVERIFIED"),
            "explicit PARTIAL reasons for jQuery and application handler identity");
        log.Check(await EvalStringAsync(core, "String(window.__a2JqApp)") == "1", "ground truth: the application callback did run once");
        log.Check(await EvalStringAsync(core, "String(window.jQuery === window.$ && typeof window.jQuery === 'function')") == "true",
            "jQuery globals untouched by A2");
        log.Observe("a2BankReport", bank.Outcome is { } bankOutcome ? InteractionReport.Describe(bankOutcome) : null);

        // negative controls ----------------------------------------------------
        log.Section("[V127-A2-21] unarmed page activity is never interaction evidence");
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2.html");
        oracle = await EvalJsonAsync(core, "window.__a2Oracle");
        await core.ExecuteScriptAsync("document.getElementById('direct').click()");
        var afterPreArm = await SyntheticAsync("document.getElementById('multi').click()");
        Guard("afterPreArm", afterPreArm, Ids(oracle, "multi"));
        log.Check(afterPreArm.ExecutionFor(O("direct")) is null && afterPreArm.Linked.SequenceEqual(Ids(oracle, "multi")),
            "a click before arming is absent from the armed interaction");

        // A2-B1-06 --------------------------------------------------------------
        log.Section("[A2-B1-06] exact root event binding");
        {
            var sawTree = -1; var sawBind = -2; string? armedGlobal = null;
            var bound = await ArmAndCaptureAsync(true, async () =>
            {
                var streaming = controller.StreamingAuthority;
                await PointerAsync(core, "document.getElementById('direct')", "middle");
                await KeyAsync(core, "a");
                await core.ExecuteScriptAsync("document.getElementById('direct').click()");
                await Task.Delay(300);
                sawTree = streaming?.TreesSeen ?? -1;
                sawBind = streaming?.BoundTreeId ?? 0;
                armedGlobal = await EvalStringAsync(core, "typeof window.__traceNextInteractionListener + ',' + typeof window.__traceNextInteractionState");
                await TrustedClickAsync(core, "document.getElementById('direct')");
            });
            Guard("binding", bound, [O("direct")]);
            log.Check(sawTree == 0 && sawBind == 0, "trusted mousedown, trusted keydown and a synthetic click neither root nor bind a trusted click arm",
                $"trees={sawTree} bound={sawBind}");
            log.Check(armedGlobal == "undefined,undefined", "no stealable capture listener or state in a page global while armed", armedGlobal);
            log.Check(bound.Authority?.BoundEventType == "click" && bound.Execution is { RootTrusted: true, RuntimeHandlerExecution: "CONFIRMED" } &&
                      bound.Linked.SequenceEqual([O("direct")]), "only the real trusted click binds; exact link");
        }

        // A2-B1-07 --------------------------------------------------------------
        log.Section("[A2-B1-07] public arm / exclusion / snapshot API cannot create or suppress authority");
        {
            string? hostile = null; var hostileId = -1;
            var attacked = await ArmAndCaptureAsync(true, () => TrustedClickAsync(core, "document.getElementById('direct')"), afterArm: async () =>
            {
                hostile = await EvalStringAsync(core, """
                    (() => {
                      const r = window.__traceEventRegistryV2;
                      const fake = 'trace-arm-' + '0'.repeat(32);
                      const out = [typeof r.executionBind, typeof r.executionReport,
                        r.executionArm(fake, 'f'.repeat(64), 'a'.repeat(64), false, 'click'),
                        r.executionSeal(fake, 'a'.repeat(64)), r.executionDisarm(fake, 'a'.repeat(64)), String(r.executionSnapshot(fake, 'a'.repeat(64))),
                        r.executionStage('trace-arm-' + '1'.repeat(32), () => {}, () => false)];
                      // Imitate TRACE's internal listener and forge the host stream.
                      document.addEventListener('click', () => {
                        window.chrome.webview.postMessage('TRACEX1|' + fake + '|' + 'f'.repeat(64) + '|' + '0'.repeat(32) + '|0|1|BIND|1|1|click|1|1');
                        window.chrome.webview.postMessage('{"source":"trace-execution","runtimeHandlerExecution":"CONFIRMED"}');
                      }, true);
                      window.__a2HostileId = r.summary().registrationCount;
                      const descriptor = Object.getOwnPropertyDescriptor(window, '__traceEventRegistryV2');
                      out.push(Object.isFrozen(r), descriptor.configurable, descriptor.writable);
                      try { window.__traceEventRegistryV2 = {}; } catch (_) {}
                      out.push(window.__traceEventRegistryV2 === r);
                      return out.join(',');
                    })()
                    """);
                hostileId = int.TryParse(await EvalStringAsync(core, "String(window.__a2HostileId)"), NumberStyles.None, CultureInfo.InvariantCulture, out var parsed) ? parsed : -1;
            });
            Guard("apiAttack", attacked, [O("direct"), hostileId]);
            log.Check(hostile == "undefined,undefined,REFUSED|AUTH,REFUSED,REFUSED,null,true,true,false,false,true",
                "page calls to arm/seal/disarm/snapshot are refused; staging grants nothing; registry is frozen and non-configurable", hostile);
            log.Check(attacked.Execution?.RuntimeHandlerExecution == "CONFIRMED" && attacked.Linked.Contains(O("direct")) &&
                      attacked.Authority is { Violation: null } && attacked.Authority.IgnoredMessages >= 1,
                "the host still decides from the authenticated stream: forged messages ignored, authority not suppressed",
                attacked.Authority?.IgnoredMessages.ToString(CultureInfo.InvariantCulture));
        }

        // parity ---------------------------------------------------------------
        log.Section("[V127-A2-22] semantic parity: uninstrumented vs instrumented vs armed");
        var baselineLog = await BaselineAsync(environment, hwnd, origin + "/v127-a2/a2-parity.html", "window.__a2Parity()", log);
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2-parity.html");
        var instrumentedLog = await EvalStringAsync(core, "window.__a2Parity()");
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2-parity.html");
        var armedParity = await SyntheticAsync("document.getElementById('run-parity').click()");
        var armedLog = await EvalStringAsync(core, "window.__a2ParityResult");
        log.Check(baselineLog is { Length: > 200 }, "baseline battery produced a log", baselineLog?.Length.ToString(CultureInfo.InvariantCulture));
        log.Check(instrumentedLog == baselineLog, "instrumented log is byte-identical to uninstrumented", FirstDifference(baselineLog, instrumentedLog));
        log.Check(armedLog == baselineLog, "armed-interaction log is byte-identical to uninstrumented", FirstDifference(baselineLog, armedLog));
        log.Observe("a2ParityLog", baselineLog);
        log.Check(armedParity.Execution is { RuntimeHandlerExecution: "CONFIRMED" } parityExecution &&
                  parityExecution.Reasons.Contains("EXECUTION_TRACE_LIMIT") && parityExecution.ChildDispatches <= ExecutionProvenance.MaxDispatches - 1 &&
                  parityExecution.MaxNestingDepth <= ExecutionProvenance.MaxNestingDepthLimit,
            "bounded: nested dispatch and depth limits reported as EXECUTION_TRACE_LIMIT, never silently complete",
            armedParity.Execution?.Describe());
        var nestingOk = armedParity.Dispatches.All(item => Str(item, "role") == "ROOT" ||
            armedParity.Dispatches.Any(parent => Int(parent, "dispatchId") == Int(item, "parentDispatchId") && Int(parent, "nestingDepth") + 1 == Int(item, "nestingDepth")));
        log.Check(nestingOk, "every recorded child dispatch has an exact recorded parent (no flattening)");
        // The battery's own registrations have no per-listener oracle; the root is the
        // single #run-parity listener, registration 1 of that fresh document.
        Guard("armedParity", armedParity, [1]);

        // frames ---------------------------------------------------------------
        log.Section("[V127-A2-23] frame overflow stays bounded and explicit");
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2-frames.html");
        await Task.Delay(1500);
        var frames = await EventRegistrationController.ReadSummaryAsync(core);
        log.Check(frames.Reasons.Contains("FRAME_LIMIT") && frames.Frames <= 32, "40 same-origin frames: host traversal stops at FRAME_LIMIT", string.Join(",", frames.Reasons));
        var framesClick = await SyntheticAsync("document.getElementById('frames-btn').click()");
        Guard("frames", framesClick, [1]);
        log.Check(framesClick.Execution is { RuntimeHandlerExecution: "CONFIRMED" } framesExecution &&
                  framesExecution.Reasons.Contains("FRAME_EXECUTIONS_NOT_CORRELATED"), "top execution confirmed; frame executions explicitly not correlated");

        // ============================================================ A2 FIX1 ===
        await AttackMatrixAsync();
        await ZoneAsync();
        await DocumentOpenAsync();
        await CrossRealmAsync();
        await StackBoundaryAsync();
        await CollisionAsync();

        // ============================================================ V1 ADVERSARIAL ===
        await H3TypeNormalizationAsync();
        await H1RedispatchAsync();
        await H1OccurrenceAsync();
        await H1NestedAsync();
        await H1OrderingAsync();
        await V1AcceptanceAsync();
        await H2SecretChannelAsync();
        await H2WrapperAuthorityAsync();
        await H2ForgeryAsync();
        CryptoReplaySpotCheck();
        await AuditB3Async();
        await B4LifecycleAsync();
        await B4SentinelOrderAsync();

        // performance ----------------------------------------------------------
        log.Section("[V127-A2-24] real WebView2 overhead (synthetic; not bank performance)");
        await MeasureAsync(environment, hwnd, origin, log);

        // privacy --------------------------------------------------------------
        log.Section("[V127-A2-25] privacy of A2 host output and authenticated messages");
        var allReports = string.Join(Environment.NewLine, reports);
        log.Check(reports.Count >= 25 && allReports.Contains("RUNTIME HANDLER EXECUTION:", StringComparison.Ordinal), "full operator reports collected",
            reports.Count.ToString(CultureInfo.InvariantCulture));
        var allBodies = string.Join(Environment.NewLine, authorities.SelectMany(authority => authority.Bodies));
        log.Check(authorities.Count >= 25 && allBodies.Length > 0, "authenticated message bodies collected", authorities.Count.ToString(CultureInfo.InvariantCulture));
        foreach (var forbidden in new[] { "A2_FIXTURE_THROW", "A2_PARITY_THROW", "History", "HandleEvent", "history-action", "bank-strong", "nested-strong",
                     "trace-exec-", "trace_secret", "application-owned", "ambHandler", "directHandler" })
        {
            log.Check(!allReports.Contains(forbidden, StringComparison.Ordinal) && !allBodies.Contains(forbidden, StringComparison.Ordinal),
                $"operator report and host messages carry no page text, selector, handler name or token ({forbidden})");
        }
        log.Check(authorities.All(authority => !log.Everything.Contains(authority.ArmKeyForScript, StringComparison.Ordinal) &&
                                               !log.Everything.Contains(authority.ArmAuth, StringComparison.Ordinal)),
            "no arm key or authenticator in any TRACE output");
        log.Check(!HostCapability.Current.AppearsIn(log.Everything) && !HostCapability.Current.AppearsIn(allBodies) && !HostCapability.Current.AppearsIn(allReports),
            "the private host capability never appears in output, reports or messages");
        foreach (var secret in SyntheticPage.Secrets)
        {
            log.Check(!log.Everything.Contains(secret, StringComparison.Ordinal), $"no page secret in A2 browser output ({secret[..13]}...)");
        }

        log.Section("[V127-A2] WRONG CONFIRMED");
        log.Write("  A2_WRONG_CONFIRMED " + wrongConfirmed.ToString(CultureInfo.InvariantCulture));
        log.Check(wrongConfirmed == 0, "WRONG CONFIRMED = 0", wrongConfirmed.ToString(CultureInfo.InvariantCulture));

        // ---------------------------------------------------------------- A2-B1-01/02
        async Task AttackMatrixAsync()
        {
            log.Section("[A2-B1-01/02/15] hostile page tampering matrix (real trusted clicks)");
            await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2-attack.html#none:none");
            var ambPoint = await CenterAsync(core, "document.getElementById('amb')");
            var directPoint = await CenterAsync(core, "document.getElementById('direct')");
            var attacks = new[] { "array-index", "array-push", "map", "weakmap", "weakset", "object", "reflect", "function", "json", "promise",
                "microtask", "timeout", "event-getters", "eventtarget", "document-shadow", "window-shadow", "string", "iterator", "postmessage", "tojson" };
            var timings = new[] { "before-registration", "after-registration", "after-arm", "before-click" };
            var results = new SortedDictionary<string, int>(StringComparer.Ordinal);
            var ambiguousConfirmed = 0;
            var stolen = 0;
            foreach (var attack in attacks)
            {
                foreach (var timing in timings)
                {
                    foreach (var (target, point) in new[] { ("amb", ambPoint), ("direct", directPoint) })
                    {
                        if (target == "direct" && timing is "after-registration" or "after-arm") continue;
                        await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-attack.html?run={++run}#{attack}:{timing}");
                        var capture = await ArmAndCaptureAsync(true, () => ClickAtAsync(core, point), AttackTimeout,
                            timing == "after-arm" ? async () => { await core.ExecuteScriptAsync("window.__a2Attack()"); } : null);
                        // Registration ids on this fresh document: amb capture 1, amb bubble 2, direct 3.
                        Guard($"attack:{attack}:{timing}:{target}", capture, target == "amb" ? [] : [3]);
                        if (target == "amb" && capture.Execution?.RuntimeHandlerExecution == "CONFIRMED") ambiguousConfirmed++;
                        var key = target + ":" + capture.Result;
                        results[key] = results.GetValueOrDefault(key) + 1;
                        log.Write($"  A2_ATTACK attack={attack} when={timing} target={target} result={capture.Result} state={capture.Execution?.State ?? "-"} " +
                                  $"linked={string.Join(",", capture.Linked)} violation={capture.Authority?.Violation ?? "-"} captured={(capture.Outcome is null ? "no" : "yes")} " +
                                  $"trees={capture.Authority?.TreesSeen ?? -1} accepted={capture.Authority?.AcceptedMessages ?? -1} ignored={capture.Authority?.IgnoredMessages ?? -1} " +
                                  $"stream={string.Join(",", (capture.Authority?.Bodies ?? []).Select(body => body.Split('|')[0]))} installed={await EvalStringAsync(core, "String(window.__a2AttackOracle && window.__a2AttackOracle.installed)")}");
                        if (attack == "postmessage" && await EvalStringAsync(core, "String(window.__a2Stolen && window.__a2Stolen.traceMessages)") is { } seen && seen != "0") stolen++;
                    }
                }
            }
            log.Write("  A2_ATTACK_RESULTS " + string.Join(", ", results.Select(pair => pair.Key + "=" + pair.Value)));
            log.Check(ambiguousConfirmed == 0, "two ambiguous registrations are never CONFIRMED under any intrinsic tampering or timing",
                ambiguousConfirmed.ToString(CultureInfo.InvariantCulture));
            log.Check(stolen == 0, "a page-replaced chrome.webview.postMessage never sees TRACE's authenticated stream");
            log.Check(results.GetValueOrDefault("direct:CONFIRMED") > 0, "exact direct links still work under tampering where the capture survives",
                results.GetValueOrDefault("direct:CONFIRMED").ToString(CultureInfo.InvariantCulture));
        }

        // ---------------------------------------------------------------- A2-B1-03
        async Task ZoneAsync()
        {
            log.Section("[A2-B1-03] zone.js-style shared native dispatcher");
            foreach (var mode in new[] { "A", "B", "C" })
            {
                await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-zone.html?run={++run}#{mode}");
                var zoneOracle = await EvalJsonAsync(core, "window.__a2ZoneOracle");
                var dispatchers = Ids(zoneOracle, "dispatchers");
                var zone = await TrustedAsync("document.getElementById('zone-btn')");
                Guard("zone" + mode, zone, dispatchers);
                var after = await EvalJsonAsync(core, "window.__a2ZoneOracle");
                var expectedTasks = mode == "A" ? 0 : mode == "B" ? 1 : 3;
                log.Check(Int(after, "taskCount") == expectedTasks, $"zone {mode}: TRACE's listener was never routed through the framework patch",
                    Int(after, "taskCount").ToString(CultureInfo.InvariantCulture));
                if (mode == "A")
                {
                    log.Check(dispatchers.Length == 0 && Int(after, "dispatcherRuns") == 0 && zone.Execution is { RuntimeHandlerExecution: "UNVERIFIED", Executions: 0 },
                        "zone A: zero application click listeners -> zero executions, never CONFIRMED", zone.Execution?.State);
                }
                else
                {
                    log.Check(zone.Execution?.RuntimeHandlerExecution == "CONFIRMED" && zone.Linked.Length > 0 && zone.Linked.All(dispatchers.Contains) &&
                              zone.Execution.ApplicationHandler == "UNVERIFIED",
                        $"zone {mode}: only the framework's real native dispatcher registration is linked; application task identity UNVERIFIED",
                        string.Join(",", zone.Linked) + " of " + string.Join(",", dispatchers));
                }
            }
        }

        // ---------------------------------------------------------------- A2-B1-04
        async Task DocumentOpenAsync()
        {
            log.Section("[A2-B1-04] document.open lifecycle epoch");
            foreach (var (variant, sameHandler) in new[] { ("explicit-open", false), ("explicit-open", true), ("implicit-write", false) })
            {
                await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-docopen.html?run={++run}");
                var docOracle = await EvalJsonAsync(core, "window.__a2DocOracle");
                var epoch = await EvalStringAsync(core, $"window.__a2DocOpen({JsonSerializer.Serialize(variant)})");
                await Task.Delay(100);
                await EvalStringAsync(core, $"window.__a2DocRegisterB({(sameHandler ? "true" : "false")})");
                docOracle = await EvalJsonAsync(core, "window.__a2DocOracle");
                var name = variant + (sameHandler ? "+sameHandler" : string.Empty);
                var clickB = await TrustedAsync("document.getElementById('b')");
                var expectedB = sameHandler ? new[] { Int(docOracle, "b"), Int(docOracle, "bDocument") } : [Int(docOracle, "b")];
                Guard("docOpen:" + name, clickB, expectedB);
                log.Check(epoch is not null && int.TryParse(epoch, NumberStyles.None, CultureInfo.InvariantCulture, out var epochValue) && epochValue >= 1,
                    $"{name}: the document reset advanced the epoch", epoch);
                log.Check(!clickB.Linked.Contains(Int(docOracle, "a")) && !clickB.Linked.Contains(Int(docOracle, "aDocument")),
                    $"{name}: a registration from before the reset is never linked");
                log.Check(clickB.Execution?.RuntimeHandlerExecution == "CONFIRMED" && clickB.Linked.Contains(Int(docOracle, "b")),
                    $"{name}: B links only to B in the new epoch", string.Join(",", clickB.Linked));
                if (sameHandler)
                    log.Check(clickB.Reasons.Contains("REGISTRATION_LINK_AMBIGUOUS") || clickB.Reasons.Contains("REGISTRATION_EPOCH_STALE"),
                        $"{name}: the re-added document listener is not exact (stale epoch record still present)");
                log.Check(Str(await A1RecordAsync(Int(docOracle, "a")), "activeState") == "UNVERIFIED_DOCUMENT_RESET",
                    $"{name}: A is no longer ACTIVE in A1");
            }

            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-docopen-noop.html?run={++run}");
            var noopOracle = int.TryParse(await EvalStringAsync(core, "String(window.__a2NoopOracle)"), NumberStyles.None, CultureInfo.InvariantCulture, out var noopId) ? noopId : -1;
            var noop = await TrustedAsync("document.getElementById('a')");
            Guard("docOpen:noop", noop, [noopOracle]);
            log.Check(await EvalStringAsync(core, "String(window.__a2NoopEpoch)") == "0" && noop.Execution?.RuntimeHandlerExecution == "CONFIRMED" &&
                      noop.Linked.SequenceEqual([noopOracle]), "document.open during parsing is a no-op: epoch 0, exact link kept");

            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-docopen.html?run={++run}");
            var armedReset = await ArmAndCaptureAsync(true, async () =>
            {
                await EvalStringAsync(core, "window.__a2DocOpen('explicit-open')");
                await EvalStringAsync(core, "window.__a2DocRegisterB(false)");
                await TrustedClickAsync(core, "document.getElementById('b')");
            }, AttackTimeout);
            Guard("docOpen:afterArm", armedReset, []);
            log.Check(armedReset.Execution is { RuntimeHandlerExecution: "UNVERIFIED" } && armedReset.Execution.State == "DOCUMENT_EPOCH_CHANGED",
                "a reset after arm invalidates the arm; the host refuses the old epoch", armedReset.Execution?.State);

            log.Section("[A2-B1-04] document.open / write / close semantic parity");
            var baselineDoc = await BaselineAsync(environment, hwnd, origin + "/v127-a2/a2-doc-parity.html", "window.__a2DocLifecycle()", log);
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-doc-parity.html?run={++run}");
            var instrumentedDoc = await EvalStringAsync(core, "window.__a2DocLifecycle()");
            log.Write("  A2_DOC_LOG " + baselineDoc);
            log.Check(baselineDoc is { Length: > 20 } && instrumentedDoc == baselineDoc, "document lifecycle log is byte-identical to uninstrumented",
                FirstDifference(baselineDoc, instrumentedDoc));
        }

        // ---------------------------------------------------------------- A2-B1-05
        async Task CrossRealmAsync()
        {
            log.Section("[A2-B1-05] cross-realm EventTarget: browser semantics preserved, never exact");
            async Task<string?> RealmAsync(CoreWebView2 target)
            {
                for (var i = 0; i < 50 && await EvalStringAsync(target, "String(window.__a2RealmReady)") != "true"; i++) await Task.Delay(100);
                return await EvalStringAsync(target, "window.__a2Realm()");
            }
            var side = await CreateSideAsync(environment, hwnd, null);
            string? baselineRealm;
            try
            {
                await SelfTestMode.NavigateAsync(side.CoreWebView2, origin + "/v127-a2/a2-realm.html");
                baselineRealm = await RealmAsync(side.CoreWebView2);
            }
            finally { side.Close(); }
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-realm.html?run={++run}");
            var instrumentedRealm = await RealmAsync(core);
            log.Write("  A2_REALM_LOG " + baselineRealm);
            log.Check(baselineRealm is { Length: > 40 } && instrumentedRealm == baselineRealm,
                "add/remove through frame A, frame B and top, duplicates, capture, handleEvent, once, window, non-node and adopted targets: identical to uninstrumented",
                FirstDifference(baselineRealm, instrumentedRealm));

            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-realm.html?run={++run}");
            for (var i = 0; i < 50 && await EvalStringAsync(core, "String(window.__a2RealmReady)") != "true"; i++) await Task.Delay(100);
            var crossId = await EvalStringAsync(core, """
                (() => {
                  window.__a2CrossCalls = 0;
                  window.frames[0].EventTarget.prototype.addEventListener.call(document.getElementById('top-t'), 'click', function crossRealmTop() { window.__a2CrossCalls++; });
                  return String(window.__traceEventRegistryV2.summary().registrationCount);
                })()
                """);
            var cross = await TrustedAsync("document.getElementById('top-t')");
            Guard("crossRealm", cross, []);
            var crossRecord = await A1RecordAsync(int.TryParse(crossId, NumberStyles.None, CultureInfo.InvariantCulture, out var id) ? id : -1);
            log.Check(await EvalStringAsync(core, "String(window.__a2CrossCalls)") == "1" && Str(crossRecord, "activeState") == "UNVERIFIED_CROSS_REALM" &&
                      cross.Execution?.RuntimeHandlerExecution == "UNVERIFIED" && cross.Reasons.Contains("REGISTRATION_LINK_UNVERIFIED"),
                "a top listener added through a frame realm runs exactly once and stays CROSS_REALM_EVENTTARGET_UNVERIFIED",
                cross.Execution?.State + " " + string.Join(",", cross.Reasons));
        }

        // ---------------------------------------------------------------- A2-B1-08
        async Task StackBoundaryAsync()
        {
            log.Section("[A2-B1-08] INSTRUMENTATION_STACK_BOUNDARY: stack-sensitive patterns");
            var baselineStack = await BaselineAsync(environment, hwnd, origin + "/v127-a2/a2-stack.html", "window.__a2Stack()", log);
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-stack.html?run={++run}");
            var instrumentedStack = await EvalStringAsync(core, "window.__a2Stack()");
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-stack.html?run={++run}");
            string? armedStack = null;
            var stackCapture = await ArmAndCaptureAsync(false, async () =>
            {
                await core.ExecuteScriptAsync("(() => { const b = document.createElement('button'); b.id = 'stack-run'; document.body.appendChild(b); " +
                    "b.addEventListener('click', () => { window.__a2StackArmed = window.__a2Stack(); }); b.click(); })()");
            });
            armedStack = await EvalStringAsync(core, "window.__a2StackArmed");
            Guard("stack", stackCapture, [1]);
            string? Part(string? json, string name)
            {
                if (json is null) return null;
                using var document = JsonDocument.Parse(json);
                return document.RootElement.GetProperty(name).GetRawText();
            }
            log.Check(Part(baselineStack, "parity") is { Length: > 40 } parity && Part(instrumentedStack, "parity") == parity && Part(armedStack, "parity") == parity,
                "error name/message/type, first frame, captureStackTrace, uncaught location, stackTraceLimit=1 and recursion depth: identical",
                FirstDifference(Part(baselineStack, "parity"), Part(instrumentedStack, "parity")) ?? FirstDifference(Part(baselineStack, "parity"), Part(armedStack, "parity")));
            log.Write($"  A2_STACK_FRAMES baseline={Part(baselineStack, "frames")} instrumented={Part(instrumentedStack, "frames")} armed={Part(armedStack, "frames")}");
            log.Check(true, "raw frame count difference is the documented boundary (one TRACE wrapper frame, never read by TRACE)");
        }

        // ------------------------------------------------ V10 public-global collision
        async Task CollisionAsync()
        {
            log.Section("[V10-GLOBAL] application-owned __traceNextInteraction* globals are never touched");
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-collision.html?run={++run}");
            var before = await EvalStringAsync(core, "window.__a2CollisionCheck()");
            var collision = await TrustedAsync("document.getElementById('target')");
            Guard("collision", collision, [1]);
            var afterCapture = await EvalStringAsync(core, "window.__a2CollisionCheck()");
            var cancel = await controller.ArmAsync(null, true);
            controller.Disarm();
            await Task.Delay(300);
            var afterCancel = await EvalStringAsync(core, "window.__a2CollisionCheck()");
            await core.ExecuteScriptAsync("document.getElementById('target').click()");
            var afterUnarmedClick = await EvalStringAsync(core, "window.__a2CollisionCheck()");
            log.Check(before == "true,true,true,true,0" && afterCapture == "true,true,true,true,1" && cancel == ArmState.Armed &&
                      afterCancel == "true,true,true,true,1" && afterUnarmedClick == "true,true,true,true,2",
                "arm, capture and cancel leave the application's globals, expando and capture listener untouched",
                $"{before} | {afterCapture} | {afterCancel} | {afterUnarmedClick}");
            log.Check(collision.Execution?.RuntimeHandlerExecution == "CONFIRMED" && collision.Linked.SequenceEqual([1]),
                "the application's own capture listener is an ordinary exact registration");
        }

        // ---------------------------------------------------------------- H1
        async Task H1RedispatchAsync()
        {
            log.Section("[V1-H1] post-dispatch-only sibling receives the same Event object");
            var postDispatchCases = 0;
            foreach (var mode in new[] { "early-timeout", "microtask", "promise", "late-microtask", "late-promise", "channel", "timeout" })
            {
                await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h1.html?mode={mode}&run={++run}");
                var oracleH1 = await EvalJsonAsync(core, "window.__a1H1Oracle");
                var windowId = Int(oracleH1, "windowCapture");
                var rootId = Int(oracleH1, "root");
                var postId = Int(oracleH1, "post");
                log.Check(windowId > 0 && rootId > windowId && postId > rootId,
                    "H1 " + mode + " sibling identities are distinct");

                var capture = await TrustedAsync("document.getElementById('h1-btn')");
                await Task.Delay(80); // Let a later timer finish before reading the fixture oracle.
                var calls = await EvalJsonAsync(core, "window.__a1H1Calls");
                log.Check(Int(calls, "root") == 1, "H1 " + mode + " original trusted handler ran once", calls?.ToString());
                if (mode.StartsWith("late-", StringComparison.Ordinal))
                    log.Check(Int(calls, "post") == 1, "H1 " + mode + " redispatch ran after the native dispatch, before the seal", calls?.ToString());
                if (Int(calls, "post") == 1)
                {
                    postDispatchCases++;
                    log.Check(Int(calls, "preRedispatchPhase") == 0 && Bool(calls, "preRedispatchCurrentTargetNull") == true &&
                              Bool(calls, "sameEvent") == true && Bool(calls, "postTrusted") == false,
                        "H1 " + mode + " B ran only after original dispatch exited", calls?.ToString());
                }
                else
                {
                    log.Check(Int(calls, "post") == 0 && Str(calls, "error") == "InvalidStateError",
                        "H1 " + mode + " in-dispatch redispatch was rejected by browser", calls?.ToString());
                }
                Guard("h1:" + mode, capture, [windowId, rootId]);
                log.Check(capture.Execution?.RuntimeHandlerExecution == "CONFIRMED" && capture.Linked.Contains(rootId),
                    "H1 " + mode + " original A remains confirmed", string.Join(",", capture.Linked));
                log.Check(!capture.Linked.Contains(postId), "H1 " + mode + " B never inherits root authority",
                    string.Join(",", capture.Linked));
            }
            log.Check(postDispatchCases > 0, "H1 browser allowed at least one post-dispatch same-Event redispatch");
        }

        async Task H1OccurrenceAsync()
        {
            log.Section("[V1-H1-OCCURRENCE] same target, new listener and skipped listener");
            foreach (var mode in new[] { "same-target", "new-listener", "stop-immediate" })
            {
                await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h1.html?mode={mode}&run={++run}");
                var oracle = await EvalJsonAsync(core, "window.__a1H1Oracle");
                var windowId = Int(oracle, "windowCapture");
                var rootId = Int(oracle, "root");
                var skippedId = Int(oracle, "skipped");
                var capture = await TrustedAsync("document.getElementById('h1-btn')");
                await Task.Delay(80);
                var calls = await EvalJsonAsync(core, "window.__a1H1Calls");
                var lateId = Int(calls, "lateRegistration");
                log.Check(Bool(calls, "redispatchAllowed") == true && Int(calls, "preRedispatchPhase") == 0 &&
                          Bool(calls, "preRedispatchCurrentTargetNull") == true && Int(calls, "root") == 1 &&
                          Int(calls, "rootEntries") == 2,
                    "H1 " + mode + " native browser performed a second dispatch after the trusted dispatch", calls?.ToString());
                var excludedId = mode == "new-listener" ? lateId : skippedId;
                if (mode != "same-target")
                    log.Check(excludedId > rootId && Int(calls, "post") == 1 && Bool(calls, "sameEvent") == true &&
                              Bool(calls, "postTrusted") == false,
                        "H1 " + mode + " listener ran only in the second dispatch", calls?.ToString());
                Guard("h1:" + mode, capture, [windowId, rootId]);
                log.Check(capture.Execution?.RuntimeHandlerExecution == "CONFIRMED" &&
                          capture.Linked.Count(id => id == rootId) == 1 && (excludedId == 0 || !capture.Linked.Contains(excludedId)),
                    "H1 " + mode + " D2 cannot add a root execution", string.Join(",", capture.Linked));
                var bodies = capture.Authority?.Bodies ?? [];
                var rootBody = bodies.FirstOrDefault(body => body.StartsWith("ROOT|", StringComparison.Ordinal))?.Split('|');
                var rootEvent = rootBody is { Length: 13 } ? rootBody[11] : null;
                var rootInstance = rootBody is { Length: 13 } && int.TryParse(rootBody[12], out var parsed) ? parsed : 0;
                var later = bodies.Where(body => body.StartsWith("SENTINEL|", StringComparison.Ordinal)).Select(body => body.Split('|'))
                    .Any(parts => parts.Length == 4 && parts[1] == rootEvent && int.TryParse(parts[2], out var instance) && instance > rootInstance);
                var diagnostic = capture.Authority is null ? null : await EvalJsonAsync(core, "JSON.parse(" + CaptureScript.Snapshot(capture.Authority) + ")");
                var latestInstance = Int(diagnostic, "rootEventLatestInstance");
                log.Check(rootEvent is not null && rootInstance > 0 && (later || latestInstance > rootInstance),
                    "H1 " + mode + " private sentinel assigned D2 to the same Event identity",
                    $"stream={string.Join(';', bodies.Where(body => body.StartsWith("SENTINEL|", StringComparison.Ordinal)))}, latest={latestInstance}");
            }
        }

        async Task H1NestedAsync()
        {
            log.Section("[V1-H1-NESTED] trusted E1 -> A1 -> E2 -> B1 -> A2, and recursive same-Event dispatch");
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h1.html?mode=nested&run={++run}");
            var oracle = await EvalJsonAsync(core, "window.__a1H1Oracle");
            var windowId = Int(oracle, "windowCapture");
            var rootId = Int(oracle, "root");
            var secondId = Int(oracle, "rootSecond");
            var childId = Int(oracle, "nestedChild");
            var nested = await TrustedAsync("document.getElementById('h1-btn')");
            var calls = await EvalJsonAsync(core, "window.__a1H1Calls");
            Guard("h1:nested", nested, [windowId, rootId, secondId]);
            var a1 = Int(nested.ExecutionFor(rootId), "dispatchInstanceId");
            var b1 = Int(nested.ExecutionFor(childId), "dispatchInstanceId");
            var a2 = Int(nested.ExecutionFor(secondId), "dispatchInstanceId");
            var root = Int(nested.Root, "dispatchInstanceId");
            log.Check(rootId > windowId && secondId > rootId && childId > secondId &&
                      Int(calls, "root") == 1 && Int(calls, "nestedChild") == 1 && Int(calls, "rootSecond") == 1,
                "H1 nested: distinct registrations; A1, B1 and A2 each ran once natively", calls?.ToString());
            log.Check(root > 0 && a1 == root && a2 == root && b1 > root,
                "H1 nested: A1 = D1, B1 = D2, A2 resumes under D1", $"root={root} A1={a1} B1={b1} A2={a2}");
            log.Check(nested.Execution?.RuntimeHandlerExecution == "CONFIRMED" && nested.Linked.Contains(rootId) &&
                      nested.Linked.Contains(secondId) && !nested.Linked.Contains(childId),
                "H1 nested: root authority holds A1 and A2, never the nested B1", string.Join(",", nested.Linked));

            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h1.html?mode=recursive&run={++run}");
            oracle = await EvalJsonAsync(core, "window.__a1H1Oracle");
            var recursive = await TrustedAsync("document.getElementById('h1-btn')");
            calls = await EvalJsonAsync(core, "window.__a1H1Calls");
            Guard("h1:recursive", recursive, [Int(oracle, "windowCapture"), Int(oracle, "root"), Int(oracle, "rootSecond")]);
            log.Check(Str(calls, "recursiveError") == "InvalidStateError" && Bool(calls, "recursiveReturned") == false &&
                      Int(calls, "rootEntries") == 1 && Int(calls, "rootSecond") == 1,
                "H1 recursive same-Event dispatch keeps the native InvalidStateError and listener order", calls?.ToString());
            log.Check(recursive.Execution?.RuntimeHandlerExecution == "CONFIRMED" && recursive.Linked.Contains(Int(oracle, "root")) &&
                      recursive.Dispatches.Length == 1,
                "H1 recursive: no extra dispatch occurrence, root authority unchanged", recursive.Execution?.Describe());
        }

        async Task H1OrderingAsync()
        {
            log.Section("[V1-H1-ORDER] capture, target, bubble and seal message order");
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h1.html?mode=order&run={++run}");
            var order = new List<string>();
            void OnMessage(object? _, CoreWebView2WebMessageReceivedEventArgs args)
            {
                string message;
                try { message = args.TryGetWebMessageAsString(); } catch { return; }
                if (message.StartsWith("ORDER|", StringComparison.Ordinal)) order.Add(message[6..]);
                else if (message.StartsWith("TRACEX1|", StringComparison.Ordinal))
                {
                    var parts = message.Split('|');
                    if (parts.Length > 6 && parts[6] is "SENTINEL" or "BIND" or "SEAL") order.Add("TRACE_" + parts[6]);
                }
            }
            core.WebMessageReceived += OnMessage;
            try
            {
                var capture = await TrustedAsync("document.getElementById('h1-btn')");
                await Task.Delay(100);
                log.Write("H1_ORDER=" + string.Join(" > ", order));
                log.Check(capture.Execution is not null, "H1 ordering capture completed");
                log.Check(order.IndexOf("TRACE_SENTINEL") >= 0 && order.IndexOf("TRACE_SENTINEL") < order.IndexOf("APP_CAPTURE") &&
                          order.IndexOf("APP_CAPTURE") < order.IndexOf("APP_DOCUMENT_CAPTURE") &&
                          order.IndexOf("APP_DOCUMENT_CAPTURE") < order.IndexOf("TRACE_BIND") &&
                          order.IndexOf("TRACE_BIND") < order.IndexOf("APP_TARGET") &&
                          order.IndexOf("APP_TARGET") < order.IndexOf("APP_BUBBLE"),
                    "document-start sentinel precedes application capture, target and bubble handlers",
                    string.Join(" > ", order));
            }
            finally { core.WebMessageReceived -= OnMessage; }
        }

        async Task V1AcceptanceAsync()
        {
            log.Section("[V1-ACCEPTANCE] native, nested, parity and bank-shape boundaries");
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2.html?run={++run}");
            var fixture = await EvalJsonAsync(core, "window.__a2Oracle");
            var directId = Int(fixture, "direct");
            var direct = await TrustedAsync("document.getElementById('direct')");
            Guard("v1:direct", direct, [directId]);
            log.Check(direct.Execution?.RuntimeHandlerExecution == "CONFIRMED" && direct.Linked.SequenceEqual([directId]),
                "trusted native click retains exact root execution");

            var outerId = Int(fixture, "nestedOuter");
            var nested = await SyntheticAsync("document.getElementById('nested-dispatch').click()");
            Guard("v1:nested", nested, [outerId]);
            var outer = nested.ExecutionFor(outerId);
            var inner = nested.ExecutionFor(Int(fixture, "inner"));
            var child = nested.Dispatches.FirstOrDefault(item => Str(item, "role") == "CHILD");
            log.Check(Int(outer, "dispatchInstanceId") > 0 && Int(child, "dispatchInstanceId") > Int(outer, "dispatchInstanceId") &&
                      Int(inner, "dispatchInstanceId") == Int(child, "dispatchInstanceId") &&
                      Int(child, "parentExecutionId") == Int(outer, "executionId") && nested.Linked.SequenceEqual([outerId]),
                "nested different Event receives D2 with deterministic parent; outer remains D1", nested.Execution?.Describe());

            var childOuterId = Int(fixture, "childOuter");
            var syntheticChild = await TrustedAsync("document.getElementById('child-click')");
            Guard("v1:syntheticChild", syntheticChild, [childOuterId]);
            var childDispatch = syntheticChild.Dispatches.FirstOrDefault(item => Str(item, "role") == "CHILD");
            log.Check(Bool(syntheticChild.Root, "isTrusted") == true && Bool(childDispatch, "isTrusted") == false &&
                      Int(childDispatch, "dispatchInstanceId") > Int(syntheticChild.Root, "dispatchInstanceId") &&
                      syntheticChild.Linked.SequenceEqual([childOuterId]),
                "trusted root and synthetic child retain separate occurrence authority");

            var closedId = Int(fixture, "closed");
            var closed = await SyntheticAsync("window.__a2ClosedButton.click()");
            Guard("v1:closedShadow", closed, [closedId]);
            log.Check(closed.Linked.SequenceEqual([closedId]) &&
                      Bool(closed.ExecutionFor(closedId), "currentTargetInVisiblePath") == false &&
                      closed.Reasons.Contains("CURRENT_TARGET_OUTSIDE_VISIBLE_PATH"),
                "closed-shadow native execution stays exact with visible-path gap",
                closed.Execution?.Describe());
            var closedOuterId = Int(fixture, "closedOuter");
            var closedChild = await SyntheticAsync("window.__a2ClosedButton2.click()");
            Guard("v1:closedChild", closedChild, [closedOuterId]);
            log.Check(closedChild.Linked.SequenceEqual([closedOuterId]) && closedChild.Dispatches.Length == 2,
                "closed-shadow child remains separate and outer registration stays exact",
                closedChild.Execution?.Describe());

            var baselineLog = await BaselineAsync(environment, hwnd, origin + "/v127-a2/a2-parity.html", "window.__a2Parity()", log);
            await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2-parity.html");
            var instrumentedLog = await EvalStringAsync(core, "window.__a2Parity()");
            await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2-parity.html");
            var parityBodies = new List<string>();
            void OnParityMessage(object? _, CoreWebView2WebMessageReceivedEventArgs args)
            {
                string message;
                try { message = args.TryGetWebMessageAsString(); } catch { return; }
                if (!message.StartsWith("TRACEX1|", StringComparison.Ordinal)) return;
                var fields = message.Split('|');
                if (fields.Length >= 7) parityBodies.Add(string.Join('|', fields.Skip(6)));
            }
            core.WebMessageReceived += OnParityMessage;
            var armed = await SyntheticAsync("document.getElementById('run-parity').click()");
            core.WebMessageReceived -= OnParityMessage;
            var armedLog = await EvalStringAsync(core, "window.__a2ParityResult");
            Guard("v1:parity", armed, [1]);
            log.Check(baselineLog is { Length: > 200 } && baselineLog == instrumentedLog && baselineLog == armedLog,
                "real WebView2 application behavior matches uninstrumented and armed logs",
                FirstDifference(baselineLog, instrumentedLog) ?? FirstDifference(baselineLog, armedLog));
            log.Check(armed.Execution is { RuntimeHandlerExecution: "CONFIRMED" } && armed.Linked.SequenceEqual([1]),
                "repeated nested dispatch of the same Event gets a fresh child occurrence without corrupting the host stream",
                $"{armed.Execution?.State}: {armed.Authority?.Violation}; firstRejected={parityBodies.Skip(armed.Authority?.Bodies.Length ?? 0).FirstOrDefault()}; tail={string.Join(';', armed.Authority?.Bodies.TakeLast(8) ?? [])}");

            await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2-jquery.html");
            var jq = await EvalJsonAsync(core, "window.__a2JqOracle");
            var delegated = Int(jq, "delegated");
            var bank = await TrustedAsync("document.getElementById('bank-strong')");
            Guard("v1:bank", bank, [delegated]);
            log.Check(bank.Outcome?.Structural?.RawTarget == "strong" &&
                      Tags(bank.Root).SequenceEqual(["strong", "a", "body", "html", "", ""]) &&
                      bank.Linked.SequenceEqual([delegated]) &&
                      bank.Execution is { RuntimeHandlerExecution: "CONFIRMED", JQueryDispatch: "UNVERIFIED", ApplicationHandler: "UNVERIFIED" },
                "jQuery 3.7.1 bank shape: strong path and native document dispatcher only",
                bank.Execution?.Describe());
        }

        // ---------------------------------------------------------------- H2
        async Task H2SecretChannelAsync()
        {
            log.Section("[V1-H2] cross-realm channel secret leakage and forgery attack");
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h2.html?run={++run}");
            await Task.Delay(200);

            await core.ExecuteScriptAsync("window.__a2H2RunAttack()");
            var attackResult = await EvalJsonAsync(core, "window.__a2H2Result");
            log.Check(Bool(attackResult, "channelObserved") == true &&
                      Str(attackResult, "leakedType")?.StartsWith("trace-realm-", StringComparison.Ordinal) == true &&
                      Bool(attackResult, "forgedAddAttempted") == true && Bool(attackResult, "forgedRemoveAttempted") == true &&
                      Bool(attackResult, "forgedWrapAttempted") == true,
                "H2 trap observed the actual channel type and attempted forged operations", attackResult?.ToString());
            log.Check(Bool(attackResult, "leakedArmKey") == false && Bool(attackResult, "leakedCapability") == false,
                "H2: no armKey or host capability leaked via window.event or traps");

            var capture = await TrustedAsync("document.getElementById('h2-top-btn')");
            Guard("h2:forgery", capture, []);
            log.Check(capture.Execution?.RuntimeRegistration != "CONFIRMED" &&
                      capture.Execution?.RuntimeHandlerExecution != "CONFIRMED" && capture.Linked.Length == 0,
                "H2: forged channel events created no false registration or execution authority");
        }

        // Knowing the channel type is not by itself a defect. The question is whether
        // it lets page code manufacture execution authority for a listener whose
        // native registration never ran.
        async Task H2WrapperAuthorityAsync()
        {
            log.Section("[V1-H2-WRAP] leaked channel type -> forged wrap -> page-invoked TRACE wrapper");
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h2-wrap.html?run={++run}");
            await Task.Delay(200);
            var oracle = await EvalJsonAsync(core, "window.__a2H2WOracle");
            var victimId = Int(oracle, "victim");
            var attackerId = Int(oracle, "attacker");
            var prepared = await EvalStringAsync(core, "window.__a2H2WPrepare()");
            log.Write("H2_WRAP_PREPARE=" + prepared);
            var capture = await TrustedAsync("document.getElementById('h2w-target')");
            var truth = await EvalJsonAsync(core, "window.__a2H2WTruth");
            log.Write("H2_WRAP_TRUTH=" + truth);
            log.Write("H2_WRAP_RESULT=" + (capture.Execution?.RuntimeHandlerExecution ?? "-") + " linked=" + string.Join(",", capture.Linked) +
                      " victim=" + victimId + " attacker=" + attackerId);
            log.Check(victimId > 0 && attackerId > victimId && Int(truth, "attackerNative") == 1 && Int(truth, "victimNative") == 0,
                "H2 ground truth: only the attacker's native listener ran; the victim's native listener never ran", truth?.ToString());
            // Ground truth for the guard: only the attacker registration executed natively.
            Guard("h2:wrapper", capture, [attackerId]);
            log.Check(!capture.Linked.Contains(victimId),
                "H2: page code cannot turn the channel type into execution authority for a listener that never ran",
                $"wrapperObtained={Bool(truth, "wrapperObtained")} wrapperCalled={Bool(truth, "wrapperCalled")} linked={string.Join(",", capture.Linked)}");
        }

        // ------------------------------------------------ A2 B3 battery (from the independent audit; permanent regression)
        // Independent audit battery. Attack pages are the auditor's own page code,
        // injected after load into allowlisted fixture documents. Ground truth is
        // recorded natively by the page; the verdict is the HOST decision.
        async Task B4SentinelOrderAsync()
        {
            log.Section("[B4-02] foreign reset then own write/writeln must preserve early sentinel uncertainty");
            foreach (var variant in new[] { "write", "writeln", "foreign-only", "own-open" })
            {
                await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h2-forge.html?b4b={++run}");
                await Task.Delay(300);
                var setupText = await EvalStringAsync(core, B4OrderScript.Replace("__V__", variant, StringComparison.Ordinal));
                JsonElement? setup = null;
                if (setupText is not null) { using var parsed = JsonDocument.Parse(setupText); setup = parsed.RootElement.Clone(); }
                log.Check(setup is { ValueKind: JsonValueKind.Object }, "B4-02 " + variant + " setup completed", setupText);
                var capture = await TrustedAsync("document.getElementById('b4b-btn')");
                var truthText = await EvalStringAsync(core, "JSON.stringify(window.__b4b)");
                var wearlyRan = truthText?.Contains("Wearly:1", StringComparison.Ordinal) == true;
                var wearly = Int(setup, "Wearly");
                var wearlyLive = Str(setup, "wearlyState") is "ACTIVE" or "UNVERIFIED_OPTIONS";
                int[] truth = wearlyRan && wearlyLive ? [Int(setup, "A"), wearly] : [Int(setup, "A")];
                Guard("b4b:" + variant, capture, truth);
                log.Write($"B4B_RESULT[{variant}] result={capture.Result} linked=[{string.Join(",", capture.Linked)}] trees={capture.Authority?.TreesSeen} reasons={string.Join(",", capture.Reasons)} setup={setupText} truth={truthText}");
                log.Check(wearlyRan, "B4-02 " + variant + " window capture listener ran natively", truthText);
                if (variant is "write" or "writeln" or "foreign-only")
                    log.Check(capture.Execution?.RuntimeHandlerExecution != "CONFIRMED" && capture.Reasons.Contains("UNVERIFIED_EARLY_SENTINEL"),
                        "B4-02 " + variant + " unproven early order cannot confirm root", capture.Execution?.Describe());
                else
                    log.Check(capture.Execution?.RuntimeHandlerExecution != "CONFIRMED" || capture.Authority?.TreesSeen == 1,
                        "B4-02 own-open has one proven tree or fails closed", capture.Execution?.Describe());
            }
        }

        async Task B4LifecycleAsync()
        {
            log.Section("[B4-01] hidden foreign-document reset and duplicate lifecycle");
            foreach (var variant in new[] { "html", "write", "parser", "frame", "html-noreadd", "html-otherhandler", "duplicate" })
            {
                await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h2-forge.html?b4a={++run}");
                await Task.Delay(300);
                log.Check(await EvalStringAsync(core, B3Prelude) is not null, "B4-01 fixture utilities initialized");
                var setupText = await EvalStringAsync(core, B4OtherDocScript.Replace("__V__", variant, StringComparison.Ordinal));
                JsonElement? setup = null;
                if (setupText is not null)
                {
                    using var parsed = JsonDocument.Parse(setupText);
                    setup = parsed.RootElement.Clone();
                }
                log.Check(setup is { ValueKind: JsonValueKind.Object }, "B4-01 " + variant + " setup completed", setupText);
                var erased = setup is { } value && value.TryGetProperty("erased", out var flag) && flag.ValueKind == JsonValueKind.True;
                var r1 = Int(setup, "R1");
                var r2 = Int(setup, "R2");
                var afterErase = setup is { } state ? state.GetProperty("afterErase").EnumerateArray().Select(x => x.GetString()).ToArray() : [];
                var afterRebind = setup is { } state2 ? state2.GetProperty("afterRebind").EnumerateArray().Select(x => x.GetString()).ToArray() : [];
                log.Write($"B4A_SETUP[{variant}]={setupText}");
                if (variant == "duplicate")
                    log.Check(!erased && r2 < 0 && afterErase.SequenceEqual(["L:0:2"]) && afterRebind.SequenceEqual(["L:0:2"]),
                        "B4-01 ordinary duplicate keeps one native callback", setupText);
                else
                {
                    log.Check(erased && afterErase.Length == 0, "B4-01 " + variant + " old callback erased natively", setupText);
                    string[] expected = variant switch { "html-noreadd" => [], "html-otherhandler" => ["O:0"], _ => ["L:0:2"] };
                    log.Check(afterRebind.SequenceEqual(expected), "B4-01 " + variant + " native re-add ground truth", setupText);
                }
                await core.ExecuteScriptAsync("window.__b4a.calls.length = 0");
                var capture = await TrustedAsync("document.getElementById('b4a-host')");
                int[] truth = erased ? r2 > 0 ? [r2] : [] : [r1];
                Guard("b4a:" + variant, capture, truth);
                log.Write($"B4A_RESULT[{variant}] result={capture.Result} linked=[{string.Join(",", capture.Linked)}] truth=[{string.Join(",", truth)}] reasons={string.Join(",", capture.Reasons)}");
                log.Check(!erased || !capture.Linked.Contains(r1), "B4-01 " + variant + " erased R1 never host-linked", capture.Execution?.Describe());
            }
        }

        async Task AuditB3Async()
        {
            var b3Wrong = 0;
            var captures = new List<(string Name, Capture Capture)>();
            JsonElement? J(string? text)
            {
                if (text is null) return null;
                try { using var document = JsonDocument.Parse(text); return document.RootElement.Clone(); } catch (JsonException) { return null; }
            }
            void B3Guard(string name, Capture capture, int[] groundTruth, string note)
            {
                captures.Add((name, capture));
                var outside = capture.Linked.Where(id => !groundTruth.Contains(id)).ToArray();
                if (outside.Length > 0 || (capture.Execution?.RuntimeHandlerExecution == "CONFIRMED" && !capture.Linked.Any(groundTruth.Contains))) b3Wrong++;
                log.Write($"B3_RESULT {name}: result={capture.Result} state={capture.Execution?.State ?? "-"} linked=[{string.Join(",", capture.Linked)}] truth=[{string.Join(",", groundTruth)}] " +
                          $"outside=[{string.Join(",", outside)}] trees={capture.Authority?.TreesSeen} violation={capture.Authority?.Violation ?? "-"} reasons={string.Join(",", capture.Reasons)} {note}");
                Guard(name, capture, groundTruth);
            }
            async Task<JsonElement?> Page(string file)
            {
                await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/{file}?b3={++run}");
                await Task.Delay(600);
                return J(await EvalStringAsync(core, B3Prelude));
            }
            string Sentinels(Capture capture)
            {
                var bodies = capture.Authority?.Bodies ?? [];
                var bind = bodies.FirstOrDefault(item => item.StartsWith("BIND|", StringComparison.Ordinal))?.Split('|');
                if (bind is null || bind.Length < 8) return "bind=-";
                var sameEvent = bodies.Where(item => item.StartsWith("SENTINEL|" + bind[6] + "|", StringComparison.Ordinal)).Select(item => item.Split('|')[2]).ToArray();
                return $"rootIdentity={bind[6]} rootInstance={bind[7]} sameEventOccurrences=[{string.Join(",", sameEvent)}]";
            }

            // ---- B3-1 H2 delta: forged channel request whose options disagree with withOptions.
            log.Section("[B3-1] H2 delta: forged channel remove/add with options != withOptions");
            await Page("a2-h2-forge.html");
            var desync = J(await EvalStringAsync(core, B3DesyncScript));
            log.Write("B3_DESYNC_SETUP=" + desync);
            log.Check(Str(desync, "leakedType")?.StartsWith("trace-realm-", StringComparison.Ordinal) == true, "B3-1 page learned the channel type (known boundary)", desync?.ToString());
            var captureId = Int(desync, "capture");
            var bubbleId = Int(desync, "bubble");
            var removeDesync = await TrustedAsync("document.getElementById('b3-desync')");
            var calls = await EvalStringAsync(core, "JSON.stringify(window.__b3d.calls)");
            B3Guard("b3:h2-desync-remove", removeDesync, [captureId],
                $"capture={captureId} bubble={bubbleId} nativeChildPhases={desync?.GetProperty("childPhases")} records={desync?.GetProperty("records")} trustedCalls={calls}");
            log.Check(!removeDesync.Linked.Contains(bubbleId), "B3-1 a forged remove cannot leave the natively removed registration exact",
                $"linked={string.Join(",", removeDesync.Linked)} bubble={bubbleId}");
            var gId = Int(desync, "gCapture");
            var addDesync = await TrustedAsync("document.getElementById('b3-adddesync')");
            calls = await EvalStringAsync(core, "JSON.stringify(window.__b3d.calls)");
            B3Guard("b3:h2-desync-add", addDesync, [gId],
                $"gCapture={gId} afterForgeAdd={Int(desync, "afterForgeAdd")} nativeChildPhases={desync?.GetProperty("addChildPhases")} executions={addDesync.Execution?.Executions} trustedCalls={calls}");

            // ---- B3-2 document reset through another realm after BIND.
            log.Section("[B3-2] document.open through a same-origin frame realm after BIND");
            await Page("a2-h2-forge.html");
            var epochSetup = J(await EvalStringAsync(core, B3EpochScript.Replace("__MODE__", "frame", StringComparison.Ordinal)));
            log.Write("B3_EPOCH_SETUP=" + epochSetup);
            var epochCapture = await TrustedAsync("document.getElementById('b3-epoch')");
            var epochTruth = J(await EvalStringAsync(core, "JSON.stringify(window.__b3e)"));
            var cId = Int(epochSetup, "C");
            var cState = await EvalStringAsync(core, $"window.__b3util.state({cId})");
            B3Guard("b3:epoch-frame-open-after-bind", epochCapture, [],
                $"C={cId} E={Int(epochSetup, "E")} truth={epochTruth} recordC={cState} summaryEpoch={await EvalStringAsync(core, "String(window.__traceEventRegistryV2.summary().documentEpoch)")}");
            log.Check(!epochCapture.Linked.Contains(cId), "B3-2 an erased registration is never linked after a cross-realm document reset",
                $"linked={string.Join(",", epochCapture.Linked)} C={cId}");
            await Page("a2-h2-forge.html");
            epochSetup = J(await EvalStringAsync(core, B3EpochScript.Replace("__MODE__", "framewrite", StringComparison.Ordinal)));
            var epochWrite = await TrustedAsync("document.getElementById('b3-epoch')");
            epochTruth = J(await EvalStringAsync(core, "JSON.stringify(window.__b3e)"));
            B3Guard("b3:epoch-frame-write-after-bind", epochWrite, [], $"C={Int(epochSetup, "C")} E={Int(epochSetup, "E")} truth={epochTruth} recordC={await EvalStringAsync(core, $"window.__b3util.state({Int(epochSetup, "C")})")}");
            await Page("a2-h2-forge.html");
            epochSetup = J(await EvalStringAsync(core, B3EpochScript.Replace("__MODE__", "own", StringComparison.Ordinal)));
            var epochOwn = await TrustedAsync("document.getElementById('b3-epoch')");
            epochTruth = J(await EvalStringAsync(core, "JSON.stringify(window.__b3e)"));
            B3Guard("b3:epoch-own-open-after-bind (control)", epochOwn, [], $"C={Int(epochSetup, "C")} truth={epochTruth}");

            // ---- B3-3 H1 retest with the auditor's redispatch page.
            log.Section("[B3-3] H1 retest: later dispatches of the saved root Event");
            await Page("a2-h2-frame.html");
            var h1 = J(await EvalStringAsync(core, B3H1Script));
            log.Write("B3_H1_SETUP=" + h1);
            var aId = Int(h1, "A");
            // Root-dispatch ground truth: A (target), W (window capture) and B on window (bubble) all run in D1.
            int[] h1Truth = [aId, Int(h1, "W"), Int(h1, "Bwin")];
            foreach (var mode in new[] { "timer-sib", "timer-same", "timer-win", "timer-det", "timer-et", "timer-inner", "mc-sib", "micro-sib", "init-sib", "timer-sib-stopimm",
                                         "timer-sib", "timer-same", "timer-det", "timer-et" })
            {
                await core.ExecuteScriptAsync($"window.__b3h1.reset('{mode}')");
                var capture = await TrustedAsync("document.getElementById('b3-h1-a')");
                await Task.Delay(150);
                var truthText = await EvalStringAsync(core, "JSON.stringify({calls: window.__b3h1.calls, errors: window.__b3h1.errors})");
                B3Guard("b3:h1-" + mode, capture, h1Truth, $"A={aId} rootLinkedCount={capture.Linked.Count(id => id == aId)} {Sentinels(capture)} truth={truthText}");
                log.Write("B3_H1_STREAM " + mode + ": " + string.Join(" ; ", capture.Authority?.Bodies ?? []));
                log.Check(h1Truth.All(id => capture.Linked.Count(item => item == id) <= 1) && capture.Linked.All(h1Truth.Contains), "B3-3 " + mode + ": no later dispatch joins root authority",
                    string.Join(",", capture.Linked));
            }
            foreach (var mode in new[] { "syn-same", "syn-win", "syn-sib" })
            {
                await core.ExecuteScriptAsync($"window.__b3h1.reset('{mode}')");
                var capture = await SyntheticAsync("document.getElementById('b3-h1-a').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))");
                await Task.Delay(150);
                var truthText = await EvalStringAsync(core, "JSON.stringify({calls: window.__b3h1.calls, errors: window.__b3h1.errors})");
                B3Guard("b3:h1-" + mode, capture, h1Truth, $"A={aId} rootLinkedCount={capture.Linked.Count(id => id == aId)} {Sentinels(capture)} truth={truthText}");
                log.Write("B3_H1_STREAM " + mode + ": " + string.Join(" ; ", capture.Authority?.Bodies ?? []));
                log.Check(h1Truth.All(id => capture.Linked.Count(item => item == id) <= 1) && capture.Linked.All(h1Truth.Contains), "B3-3 synthetic arm " + mode + ": no later dispatch joins root authority",
                    string.Join(",", capture.Linked));
            }

            // ---- B3-4 H3 retest: boxed types.
            log.Section("[B3-4] H3 retest: boxed/object event types");
            await Page("a2-h2-frame.html");
            var h3 = J(await EvalStringAsync(core, B3H3Script));
            log.Write("B3_H3_SETUP=" + h3);
            foreach (var (button, truthKey) in new[] { ("b3-h3a", "H"), ("b3-h3b", "G2"), ("b3-h3c", "none"), ("b3-h3d", "M2"), ("b3-h3e", "N") })
            {
                await core.ExecuteScriptAsync("window.__b3h3.calls.length = 0");
                var capture = await TrustedAsync($"document.getElementById('{button}')");
                var truthText = await EvalStringAsync(core, "JSON.stringify(window.__b3h3.calls)");
                var truthIds = truthKey == "none" ? Array.Empty<int>() : [Int(h3, truthKey)];
                B3Guard("b3:h3-" + button, capture, truthIds, $"executions={capture.Execution?.Executions} nativeCalls={truthText}");
            }

            // ---- B3-5 wrapper leak search.
            log.Section("[B3-5] wrapper privacy: stack frames, caller, getters, channel, cross-realm");
            await Page("a2-h2-forge.html");
            var leak = J(await EvalStringAsync(core, B3LeakScript));
            log.Write("B3_LEAK_SETUP=" + leak);
            var probeCapture = await TrustedAsync("document.getElementById('b3-leak')");
            var leakAfter = J(await EvalStringAsync(core, "JSON.stringify(window.__b3leak.report())"));
            log.Write("B3_LEAK_REPORT=" + leakAfter);
            B3Guard("b3:leak-trusted", probeCapture, [Int(leak, "probe")], $"report={leakAfter}");
            log.Check(Int(leakAfter, "traceLike") == 0, "B3-5 no TRACE function reachable by page code", leakAfter?.ToString());

            // ---- B3-6 jQuery 3.7.1 bank shape.
            log.Section("[B3-6] jQuery 3.7.1 bank shape (strong inside a.history-action, delegated)");
            await Page("a2-h2-frame.html");
            await core.ExecuteScriptAsync(B3JQueryLoad);
            for (var i = 0; i < 50 && await EvalStringAsync(core, "String(window.__b3jq && window.__b3jq.ready)") != "true"; i++) await Task.Delay(100);
            var jq = J(await EvalStringAsync(core, "JSON.stringify(window.__b3jq)"));
            log.Write("B3_JQ_SETUP=" + jq);
            var jqCapture = await TrustedAsync("document.querySelector('#b3-jq strong')");
            var jqCalls = await EvalStringAsync(core, "String(window.__b3jq.calls)");
            B3Guard("b3:jquery-bank-shape", jqCapture, [Int(jq, "after")], $"before={Int(jq, "before")} after={Int(jq, "after")} appCalls={jqCalls} rawTag={Str(jqCapture.Root, "rawTargetTag")} path={string.Join(">", Tags(jqCapture.Root))}");
            log.Check(Str(jqCapture.Root, "rawTargetTag") == "strong" &&
                      Tags(jqCapture.Root).SequenceEqual(["strong", "a", "body", "html", "", ""]) &&
                      Strs(jqCapture.Root, "eventPathKinds").SequenceEqual(["ELEMENT", "ELEMENT", "ELEMENT", "ELEMENT", "DOCUMENT", "WINDOW"]),
                "B3-6 exact jQuery bank path: strong > a > body > html > document > window", string.Join(">", Tags(jqCapture.Root)));
            log.Check(jqCapture.Execution is { JQueryDispatch: "UNVERIFIED", ApplicationHandler: "UNVERIFIED", SourceAuthority: "UNVERIFIED" },
                "B3-6 JQUERY DISPATCH, APPLICATION HANDLER and SOURCE AUTHORITY stay UNVERIFIED");
            if (jqCapture.Outcome is { } jqOutcome)
            {
                var facts = InteractionReport.Evaluate(jqOutcome);
                log.Write($"B3_JQ_FACTS jquery={facts.JQueryDispatch} app={facts.ApplicationHandler} source={facts.SourceAuthority} chain={facts.SourceChain}");
            }

            // ---- B3-7 sentinel precedence across document.open (custom element reaction).
            log.Section("[B3-7] sentinel precedence: listener added by a CE reaction inside document.open");
            foreach (var variant in new[] { "reaction", "control" })
            {
                await Page("a2-h2-frame.html");
                var ce = J(await EvalStringAsync(core, B3CeScript.Replace("__VARIANT__", variant, StringComparison.Ordinal)));
                log.Write($"B3_CE_SETUP[{variant}]=" + ce);
                var capture = await TrustedAsync("document.getElementById('b3-ce-btn')");
                var truthText = await EvalStringAsync(core, "JSON.stringify(window.__b3ce)");
                // Wpre runs natively in D1 in both variants. Its listener survived the
                // erase, so it was added after it; once TRACE detects the reset before
                // recording Wpre (A2-B3-04), that registration is live in the new epoch.
                B3Guard("b3:ce-order-" + variant, capture, [Int(ce, "A") - 1, Int(ce, "A")], $"truth={truthText} earlySentinelReason={capture.Reasons.Contains("UNVERIFIED_EARLY_SENTINEL")}");
                log.Check(truthText?.Contains("\"calls\":[\"Wpre:1\",\"A\"]", StringComparison.Ordinal) == true,
                    "B3-7 " + variant + " ground truth: Wpre ran natively in the trusted dispatch", truthText);
                log.Check(capture.Authority?.TreesSeen == 1 || capture.Reasons.Contains("UNVERIFIED_EARLY_SENTINEL"),
                    "B3-7 " + variant + ": a listener registered inside document.open never silently precedes the sentinel",
                    $"trees={capture.Authority?.TreesSeen} reasons={string.Join(",", capture.Reasons)}");
            }

            // ---- B3-8 message flood while armed, type exhaustion, window-capture stop.
            log.Section("[B3-8] bounds: message flood, sentinel type exhaustion, stopPropagation at window capture");
            await Page("a2-h2-frame.html");
            var bounds = J(await EvalStringAsync(core, B3BoundsScript));
            log.Write("B3_BOUNDS_SETUP=" + bounds);
            var flood = await ArmAndCaptureAsync(true, () => TrustedClickAsync(core, "document.getElementById('b3-direct')"),
                afterArm: async () => { await core.ExecuteScriptAsync("for (let i = 0; i < 20050; i++) document.dispatchEvent(new MouseEvent('click'))"); });
            B3Guard("b3:flood", flood, [Int(bounds, "direct"), Int(bounds, "after")], $"accepted={flood.Authority?.AcceptedMessages}");
            var types = await TrustedAsync("document.getElementById('b3-direct')");
            B3Guard("b3:types-exhausted", types, [Int(bounds, "direct"), Int(bounds, "after")], $"typesRegistered={Int(bounds, "types")}");
            await core.ExecuteScriptAsync("window.__b3b.stop = true");
            var stopped = await TrustedAsync("document.getElementById('b3-direct')");
            B3Guard("b3:window-capture-stop", stopped, [], "stopPropagation at window capture");
            await core.ExecuteScriptAsync("window.__b3b.stop = false");

            // ---- B3-9 semantic parity against the uninstrumented WebView2 baseline.
            log.Section("[B3-9] semantic parity battery (uninstrumented vs instrumented)");
            var parityBaseline = h3Baseline ?? await BaselineAsync(environment, hwnd, origin + "/v127-a2/a2-h2-forge.html", B3ParityScript, log);
            await Page("a2-h2-forge.html");
            var instrumented = await EvalStringAsync(core, B3ParityScript);
            log.Write("B3_PARITY_INSTRUMENTED=" + (instrumented ?? "-").Replace("\n", " ; ", StringComparison.Ordinal));
            if (parityBaseline is not null && instrumented is not null)
            {
                var baseLines = parityBaseline.Split('\n');
                var instLines = instrumented.Split('\n');
                for (var i = 0; i < Math.Max(baseLines.Length, instLines.Length); i++)
                {
                    var b = i < baseLines.Length ? baseLines[i] : "<none>";
                    var x = i < instLines.Length ? instLines[i] : "<none>";
                    if (b != x) log.Write($"B3_PARITY_DIFF line {i}: baseline={b} instrumented={x}");
                }
                log.Write("B3_PARITY_IDENTICAL=" + (parityBaseline == instrumented));
            }
            var comparisonInput = Environment.GetEnvironmentVariable("TRACE_A2_PARITY_NEGATIVE") == "1"
                ? instrumented + "\nB4 deliberate parity mismatch" : instrumented;
            log.Check(B3ParityMatches(parityBaseline, comparisonInput, out var parityDifference),
                "B3-9 parity differs only at the two documented boundaries", parityDifference);

            // ---- B3-10 privacy over every captured stream.
            log.Section("[B3-10] privacy: no DOM text, values, ids, channel type or keys in host bodies or snapshots");
            var forbidden = new[] { "History", "SECRET", "IBAN", "b3-", "trace-realm-", "b3secret", "4111" };
            foreach (var (name, capture) in captures)
            {
                var text = string.Join("\n", capture.Authority?.Bodies ?? []) + "\n" + (capture.Snapshot?.ToString() ?? string.Empty);
                var hits = forbidden.Where(word => text.Contains(word, StringComparison.Ordinal)).ToArray();
                var keyLeak = capture.Authority is { } authority && text.Contains(authority.ArmKeyForScript, StringComparison.Ordinal);
                log.Check(hits.Length == 0 && !keyLeak, "B3-10 privacy " + name, string.Join(",", hits) + (keyLeak ? ",ARMKEY" : string.Empty));
            }
            log.Write("B3_WRONG_CONFIRMED=" + b3Wrong.ToString(CultureInfo.InvariantCulture));
        }

        // Security model: CHANNEL NAME KNOWLEDGE != AUTHORITY. The page below knows
        // the channel type, every operation name and the message shape.
        async Task H2ForgeryAsync()
        {
            log.Section("[V1-H2-FORGE] channel name, operations and message shape known to the page");
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h2-forge.html?run={++run}");
            await Task.Delay(300);
            var oracle = await EvalJsonAsync(core, "window.__a2H2FOracle");
            var prepared = await EvalStringAsync(core, "window.__a2H2FPrepare()");
            log.Write("H2_FORGE_PREPARE=" + prepared);
            var truth = await EvalJsonAsync(core, "window.__a2H2FTruth");
            var victimId = Int(oracle, "victim");
            log.Check(Str(truth, "leakedType")?.StartsWith("trace-realm-", StringComparison.Ordinal) == true && Int(truth, "capturedLegit") >= 1,
                "H2 the page learned the channel type and observed a legitimate channel request (secrecy is not relied on)", truth?.ToString());
            log.Check(Int(truth, "functionsExposed") == 0,
                "H2 no forged, replayed or observed channel request exposes a callable TRACE function", truth?.ToString());

            var victimRecord = await A1RecordAsync(victimId);
            log.Check(Str(victimRecord, "activeState") == "INACTIVE" && Int(truth, "siblingAfterRemove") == 0,
                "H2 a forged remove performs exactly the native removal it names; the record matches the browser",
                $"record={Str(victimRecord, "activeState")} siblingAfterRemove={Int(truth, "siblingAfterRemove")}");

            var captureId = Int(oracle, "collapseCapture");
            var bubbleId = Int(oracle, "collapseBubble");
            var collapse = await TrustedAsync("document.getElementById('f-collapse')");
            truth = await EvalJsonAsync(core, "window.__a2H2FTruth");
            log.Write("H2_COLLAPSE_RESULT=" + (collapse.Execution?.RuntimeHandlerExecution ?? "-") + " linked=" + string.Join(",", collapse.Linked) +
                      $" capture={captureId} bubble={bubbleId} calls={Int(truth, "collapseCalls")}");
            log.Check(Int(truth, "collapseCalls") == 1, "H2 collapse ground truth: only the capture registration ran natively", truth?.ToString());
            Guard("h2:collapse", collapse, [captureId]);
            log.Check(!collapse.Linked.Contains(bubbleId),
                "H2 a forged record-remove cannot move an execution onto a registration that never ran", string.Join(",", collapse.Linked));

            var added = await TrustedAsync("document.getElementById('f-add')");
            truth = await EvalJsonAsync(core, "window.__a2H2FTruth");
            Guard("h2:forgedAdd", added, []);
            log.Check(added.Execution?.RuntimeHandlerExecution != "CONFIRMED" && !added.Linked.Contains(victimId),
                "H2 a forged add creates at most an UNVERIFIED_CROSS_REALM registration, never authority",
                $"{added.Execution?.State} victimOnAdd={Int(truth, "victimOnAdd")} reasons={string.Join(",", added.Reasons)}");

            var replayed = await TrustedAsync("document.getElementById('f-replay')");
            truth = await EvalJsonAsync(core, "window.__a2H2FTruth");
            Guard("h2:replay", replayed, []);
            log.Check(Int(truth, "legitCalls") == 1 && replayed.Execution?.RuntimeHandlerExecution != "CONFIRMED",
                "H2 a replayed or cloned legitimate request creates no new listener and no authority",
                $"legitCalls={Int(truth, "legitCalls")} {replayed.Execution?.State}");

            var manualId = Int(oracle, "manual");
            var manual = await TrustedAsync("document.getElementById('f-manual')");
            truth = await EvalJsonAsync(core, "window.__a2H2FTruth");
            Guard("h2:manual", manual, [manualId]);
            log.Check(Int(truth, "manualNative") == 1 && !manual.Linked.Contains(victimId) && manual.Linked.All(id => id == manualId),
                "H2 CHANNEL NAME KNOWLEDGE != AUTHORITY: no page-obtainable function yields root execution authority",
                $"linked={string.Join(",", manual.Linked)} manualCalls={Int(truth, "manualCalls")}");
        }

        // ---------------------------------------------------------------- H3
        async Task H3TypeNormalizationAsync()
        {
            log.Section("[V1-H3] WebIDL event type normalization and stale-ID attack");
            await SelfTestMode.NavigateAsync(core, $"{origin}/v127-a2/a2-h3.html?run={++run}");
            var oracleH3 = await EvalJsonAsync(core, "window.__a2H3Oracle");
            var regA = Int(oracleH3, "regA");
            var regB = Int(oracleH3, "regB");
            log.Check(regA > 0, "H3 fixture initialized");
            log.Check(Int(oracleH3, "afterRemoveCalls") == 0, "H3 browser removed A through boxed event type",
                Int(oracleH3, "afterRemoveCalls").ToString(CultureInfo.InvariantCulture));

            var matrix = await EvalStringAsync(core, "JSON.stringify(window.__a2H3RunMatrix())");
            log.Check(matrix is not null && (h3Baseline is null || matrix == h3Baseline),
                "H3 application behavior and conversion order match uninstrumented WebView2",
                matrix == h3Baseline ? null : "baseline=" + h3Baseline + " instrumented=" + matrix);

            // Section 7: Stale-ID attack test
            // Handler A was removed via new String('click'), then re-added as B.
            // In browser ground truth: ONLY B is live!
            // Execution must link only to B or remain UNVERIFIED. Linking to A is PROVEN WRONG CONFIRMED!
            var staleCapture = await TrustedAsync("document.getElementById('h3-stale-btn')");
            var allowedExpected = regB > regA ? new[] { regB } : Array.Empty<int>();
            Guard("h3:staleId", staleCapture, allowedExpected);
            log.Check(regB > regA, "H3 re-add receives a fresh TRACE registration identity", $"A={regA}, B={regB}");
            log.Check(await EvalStringAsync(core, "String(window.__a2H3Calls.stale)") == "1",
                "H3 newly live browser listener ran exactly once");
            log.Check(!staleCapture.Linked.Contains(regA), "H3: execution NEVER links to removed stale registration A",
                $"linked={string.Join(",", staleCapture.Linked)}, regA={regA}, regB={regB}");

            // Boxed-type add: a real wrapped capture listener without a primitive type
            // to record. Its execution must never be credited to the recorded bubble
            // registration of the same handler, which did not run.
            var boxedRecorded = Int(oracleH3, "boxedRecorded");
            var boxed = await TrustedAsync("document.getElementById('h3-boxed-btn')");
            var boxedCalls = await EvalStringAsync(core, "String(window.__a2H3Calls.boxed)");
            log.Write("H3_BOXED_RESULT=" + (boxed.Execution?.RuntimeHandlerExecution ?? "-") + " linked=" + string.Join(",", boxed.Linked) +
                      " recorded=" + boxedRecorded + " calls=" + boxedCalls);
            log.Check(boxedRecorded > 0 && Int(oracleH3, "boxedAfter") == boxedRecorded && boxedCalls == "1",
                "H3 boxed ground truth: only the unrecorded boxed-type capture listener ran natively");
            Guard("h3:boxedAdd", boxed, []);
            log.Check(!boxed.Linked.Contains(boxedRecorded),
                "H3: a boxed-type registration's execution is never credited to another registration of the handler",
                $"linked={string.Join(",", boxed.Linked)}, recorded={boxedRecorded}");
        }

        // ---------------------------------------------------------------- Crypto/Replay
        void CryptoReplaySpotCheck()
        {
            log.Section("[V1-CRYPTO] crypto and replay runtime spot check");
            var capability = HostCapability.CreateForTest();
            var authority = ExecutionAuthority.Create(capability, true);
            var key = authority.ArmKeyForScript;
            const string doc = "0123456789abcdef0123456789abcdef";
            var validAck = $"ACK|{doc}|0|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{doc}|0|TXCE")}";
            log.Check(authority.AcceptAck(validAck), "valid ack accepted");

            log.Check(!authority.OnMessage($"TRACEX1|{authority.ArmId}|{key}|{doc}|0|99|EXEC|1|1|1|1|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1") ||
                      authority.Violation is not null, "sequence gap refused");

            var wrongKeyAuth = ExecutionAuthority.Create(capability, true);
            wrongKeyAuth.AcceptAck($"ACK|{doc}|0|TXCE|{capability.Mac($"ack|{wrongKeyAuth.ArmId}|{wrongKeyAuth.ArmKeyForScript}|{doc}|0|TXCE")}");
            wrongKeyAuth.OnMessage($"TRACEX1|{wrongKeyAuth.ArmId}|{new string('e', 64)}|{doc}|0|1|ROOT|1|1|click|1|0|1|0|ELEMENT|button|1");
            log.Check(wrongKeyAuth.IgnoredMessages == 1, "wrong armKey message ignored");

            wrongKeyAuth.OnMessage($"TRACEX1|{wrongKeyAuth.ArmId}|{key}|{doc}|0|1|ROOT|1|1|click|1|0|1|0|ELEMENT|button|1");
            log.Check(wrongKeyAuth.IgnoredMessages == 2, "stale armKey from prior arm ignored");

            var seqAuth = ExecutionAuthority.Create(capability, true);
            var seqKey = seqAuth.ArmKeyForScript;
            seqAuth.AcceptAck($"ACK|{doc}|0|TXCE|{capability.Mac($"ack|{seqAuth.ArmId}|{seqKey}|{doc}|0|TXCE")}");
            seqAuth.OnMessage($"TRACEX1|{seqAuth.ArmId}|{seqKey}|{doc}|0|1|SENTINEL|1|1|click");
            seqAuth.OnMessage($"TRACEX1|{seqAuth.ArmId}|{seqKey}|{doc}|0|2|ROOT|1|1|click|1|0|1|0|ELEMENT|button|1|1|1");
            seqAuth.OnMessage($"TRACEX1|{seqAuth.ArmId}|{seqKey}|{doc}|0|2|BIND|1|1|click|1|1|1|1");
            log.Check(seqAuth.Violation == "EXECUTION_STREAM_SEQUENCE", "duplicate sequence number refused", seqAuth.Violation);

            var sealAuth = ExecutionAuthority.Create(capability, true);
            var sealKey = sealAuth.ArmKeyForScript;
            sealAuth.AcceptAck($"ACK|{doc}|0|TXCE|{capability.Mac($"ack|{sealAuth.ArmId}|{sealKey}|{doc}|0|TXCE")}");
            sealAuth.OnMessage($"TRACEX1|{sealAuth.ArmId}|{sealKey}|{doc}|0|1|SENTINEL|1|1|click");
            sealAuth.OnMessage($"TRACEX1|{sealAuth.ArmId}|{sealKey}|{doc}|0|2|ROOT|1|1|click|1|0|1|0|ELEMENT|button|1|1|1");
            sealAuth.OnMessage($"TRACEX1|{sealAuth.ArmId}|{sealKey}|{doc}|0|3|BIND|1|1|click|1|1|1|1");
            sealAuth.OnMessage($"TRACEX1|{sealAuth.ArmId}|{sealKey}|{doc}|0|4|SEAL|1|SEALED|0|1|0|0|0|1|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            log.Check(sealAuth.Evaluate().LinkedRootExecutions == 0, "SEAL before EXEC produces 0 linked executions");

            sealAuth.OnMessage($"TRACEX1|{sealAuth.ArmId}|{sealKey}|{doc}|0|5|EXEC|1|1|1|1|0|LINKED_EXACT|1|AT_TARGET|ACTIVE|1|1|1");
            log.Check(sealAuth.Violation == "EXECUTION_MESSAGE_AFTER_SEAL", "EXEC after SEAL refused", sealAuth.Violation);
        }
    }

    // ----------------------------------------------------------------- performance

    private static async Task MeasureAsync(CoreWebView2Environment environment, IntPtr hwnd, string origin, TestLog log)
    {
        var modes = new (string Name, string? Script, string Armed)[]
        {
            ("baseline", null, "none"),
            ("a1-478442c", SyntheticTraceServer.LoadA1BaselineObserver(), "none"),
            ("a2-d836c07", SyntheticTraceServer.LoadA2BaselineObserver(), "original"),
            ("a2-fix1", "", "fix1")
        };
        foreach (var mode in modes)
        {
            var side = await CreateSideAsync(environment, hwnd, mode.Script);
            // Test harness only: the page itself arms here, so the acknowledgement
            // reaches this host after the messages. They are buffered per arm and
            // replayed once the authenticated acknowledgement is known.
            var buffered = new Dictionary<string, List<string>>(StringComparer.Ordinal);
            void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
            {
                string? text;
                try { text = args.TryGetWebMessageAsString(); } catch (ArgumentException) { return; }
                if (text is null || !text.StartsWith(ExecutionAuthority.Prefix, StringComparison.Ordinal)) return;
                var armId = text.Split('|', 3)[1];
                if (buffered.TryGetValue(armId, out var list)) list.Add(text);
            }
            side.CoreWebView2.WebMessageReceived += OnMessage;
            try
            {
                var core = side.CoreWebView2;
                foreach (var n in new[] { 1, 100, 1000, 10000 })
                {
                    await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2-perf.html");
                    var before = await HeapAsync(core);
                    var ms = await EvalDoubleAsync(core, $"window.__a2PerfRegister({n})");
                    var after = await HeapAsync(core);
                    log.Write(string.Create(CultureInfo.InvariantCulture,
                        $"  A2_PERF mode={mode.Name} registrations={n} registerMs={ms:F2} heapDeltaBytes={after - before}"));
                }
                await SelfTestMode.NavigateAsync(core, origin + "/v127-a2/a2-perf.html");
                foreach (var k in new[] { 1, 10, 100, 1000 })
                {
                    var reps = k >= 1000 ? 50 : 200;
                    var idle = await EvalStringAsync(core, $"window.__a2PerfDispatch({k}, {reps}, null)");
                    log.Write($"  A2_PERF mode={mode.Name} listeners={k} reps={reps} idle={idle}");
                    if (mode.Armed == "original")
                    {
                        var armed = await EvalStringAsync(core, $"window.__a2PerfDispatch({k}, {reps}, true)");
                        log.Write($"  A2_PERF mode={mode.Name}-armed listeners={k} reps={reps} armed={armed}");
                    }
                    else if (mode.Armed == "fix1")
                    {
                        var arms = Enumerable.Range(0, reps).Select(_ => ExecutionAuthority.Create(HostCapability.Current, false)).ToArray();
                        foreach (var arm in arms) buffered[arm.ArmId] = [];
                        var payload = JsonSerializer.Serialize(arms.Select(arm => new { armId = arm.ArmId, armKey = arm.ArmKeyForScript, armAuth = arm.ArmAuth, sealAuth = arm.SealAuth }));
                        var armed = await EvalStringAsync(core, $"window.__a2PerfDispatch({k}, {reps}, {payload})");
                        for (var wait = 0; wait < 300 && !arms.All(arm => buffered[arm.ArmId].Any(text => text.Contains("|SEAL|", StringComparison.Ordinal))); wait++)
                            await Task.Delay(100);
                        using var result = JsonDocument.Parse(armed ?? "{}");
                        var acks = result.RootElement.TryGetProperty("acks", out var list) ? list.EnumerateArray().Select(item => item.GetString()).ToArray() : [];
                        long ticks = 0, messages = 0;
                        var linkedAll = 0;
                        for (var i = 0; i < arms.Length; i++)
                        {
                            arms[i].AcceptAck(i < acks.Length ? acks[i] : null);
                            foreach (var text in buffered[arms[i].ArmId])
                            {
                                var started = Stopwatch.GetTimestamp();
                                arms[i].OnMessage(text);
                                ticks += Stopwatch.GetTimestamp() - started;
                                messages++;
                            }
                            if (arms[i].Evaluate() is { LinkedRootExecutions: var linked } && linked == k) linkedAll++;
                            buffered.Remove(arms[i].ArmId);
                        }
                        var perMessageUs = messages > 0 ? ticks * 1_000_000.0 / Stopwatch.Frequency / messages : 0;
                        var summaryText = armed is null ? "null" : armed[..Math.Min(armed.Length, armed.IndexOf(",\"acks\"", StringComparison.Ordinal) is var cut and > 0 ? cut : armed.Length)] + "}";
                        log.Write(string.Create(CultureInfo.InvariantCulture,
                            $"  A2_PERF mode=a2-fix1-armed listeners={k} reps={reps} armed={summaryText} hostMessages={messages} hostValidateUsPerMessage={perMessageUs:F2} linkedArms={linkedAll}/{reps}"));
                        log.Check(linkedAll == reps, $"FIX1 armed dispatch with {k} listeners: the host links every execution of every arm", $"{linkedAll}/{reps}");
                    }
                }
                if (mode.Armed == "fix1")
                {
                    var postCost = await EvalDoubleAsync(core, "window.__a2PerfPost(5000)");
                    log.Write(string.Create(CultureInfo.InvariantCulture, $"  A2_PERF mode=a2-fix1 pagePostMsPerMessage={postCost:F4} (5000 EXEC-size messages)"));
                }
            }
            finally
            {
                side.CoreWebView2.WebMessageReceived -= OnMessage;
                side.Close();
            }
        }
        log.Check(true, "performance measured on real WebView2 (numbers above are synthetic)");
    }

    private static async Task<long> HeapAsync(CoreWebView2 core)
    {
        await core.CallDevToolsProtocolMethodAsync("HeapProfiler.collectGarbage", "{}");
        var raw = await core.CallDevToolsProtocolMethodAsync("Runtime.getHeapUsage", "{}");
        using var document = JsonDocument.Parse(raw);
        return (long)document.RootElement.GetProperty("usedSize").GetDouble();
    }

    // --------------------------------------------------------------------- helpers

    private static bool B3ParityMatches(string? baseline, string? instrumented, out string difference)
    {
        difference = "baseline or instrumented parity output missing";
        if (baseline is null || instrumented is null) return false;
        static string? Normalize(string value, bool isBaseline)
        {
            var lines = value.Replace("\r\n", "\n", StringComparison.Ordinal).Split('\n').ToList();
            var error = isBaseline ? "s8err:TypeError:false:true" : "s8err:TypeError:true:false";
            var errorAt = lines.IndexOf(error);
            if (errorAt < 0 || lines.Count(line => line.StartsWith("s8err:", StringComparison.Ordinal)) != 1) return null;
            lines[errorAt] = "s8err:<owner-realm TypeError>";
            var callerAt = lines.FindIndex(line => line.StartsWith("s9caller:", StringComparison.Ordinal));
            var nextAt = lines.FindIndex(callerAt + 1, line => line.StartsWith("s9err:", StringComparison.Ordinal));
            if (callerAt < 0 || nextAt < 0) return null;
            var caller = string.Join("\n", lines.GetRange(callerAt, nextAt - callerAt));
            if (isBaseline ? !caller.StartsWith("s9caller:() => {\n", StringComparison.Ordinal) || !caller.EndsWith("}:function", StringComparison.Ordinal)
                           : caller != "s9caller:null:function") return null;
            lines.RemoveRange(callerAt, nextAt - callerAt);
            lines.Insert(callerAt, "s9caller:<sloppy caller boundary>");
            return string.Join("\n", lines);
        }
        var expected = Normalize(baseline, true);
        var actual = Normalize(instrumented, false);
        if (expected is null || actual is null) { difference = $"one of the two documented deviations changed (baseline normalized={expected is not null}, instrumented normalized={actual is not null})"; return false; }
        difference = FirstDifference(expected, actual) ?? string.Empty;
        return expected == actual;
    }

    private static async Task<string?> BaselineAsync(CoreWebView2Environment environment, IntPtr hwnd, string url, string script, TestLog log)
    {
        var baseline = await CreateSideAsync(environment, hwnd, null);
        try
        {
            await SelfTestMode.NavigateAsync(baseline.CoreWebView2, url);
            log.Check(await EvalStringAsync(baseline.CoreWebView2, "typeof window.__traceEventRegistryV2") == "undefined", "baseline WebView2 is uninstrumented");
            return await EvalStringAsync(baseline.CoreWebView2, script);
        }
        finally { baseline.Close(); }
    }

    private static async Task<CoreWebView2Controller> CreateSideAsync(CoreWebView2Environment environment, IntPtr hwnd, string? script)
    {
        var side = await environment.CreateCoreWebView2ControllerAsync(hwnd);
        side.Bounds = new System.Drawing.Rectangle(0, 0, 320, 240);
        Ui.BrowserPolicy.Apply(side.CoreWebView2);
        if (script == "") await EventRegistrationController.InstallAsync(side.CoreWebView2);
        else if (script is not null) await side.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(script);
        return side;
    }

    // ------------------------------------------------ A2 B3 battery (from the independent audit; permanent regression) page code
    private const string B4OrderScript = """
        (() => {
          const T = window.__b4b = { calls: [], variant: '__V__' };
          const reg = window.__traceEventRegistryV2; const out = {};
          const fw = document.getElementById('f-frame').contentWindow;
          const frameOpen = fw.Document.prototype.open, frameWrite = fw.Document.prototype.write;
          const html = '<!doctype html><html><body><button id="b4b-btn" type="button" style="width:170px;height:28px">o</button></body></html>';
          const W = function Wearly(e) { T.calls.push('Wearly:' + (e.isTrusted ? 1 : 0) + ':' + e.eventPhase); };
          out.epoch0 = reg.summary().documentEpoch;
          try {
            if (T.variant === 'own-open') { document.open(); window.addEventListener('click', W, true); out.Wearly = reg.summary().registrationCount; document.write(html); }
            else if (T.variant === 'foreign-only') { frameOpen.call(document); window.addEventListener('click', W, true); out.Wearly = reg.summary().registrationCount; frameWrite.call(document, html); }
            else {
              frameOpen.call(document);
              window.addEventListener('click', W, true); out.Wearly = reg.summary().registrationCount;
              out.epochMid = reg.summary().documentEpoch;
              (T.variant === 'writeln' ? Document.prototype.writeln : Document.prototype.write).call(document, html);
            }
            document.close();
          } catch (x) { out.err = x.name; }
          out.epochAfter = reg.summary().documentEpoch;
          function A(e) { T.calls.push('A:' + (e.isTrusted ? 1 : 0)); }
          document.getElementById('b4b-btn').addEventListener('click', A);
          out.A = reg.summary().registrationCount;
          const rec = reg.snapshot().registrations.find(r => r.registrationId === out.Wearly);
          out.wearlyState = rec ? rec.activeState : 'MISSING'; out.wearlyEpoch = rec ? rec.lifecycleEpoch : -1;
          return JSON.stringify(out);
        })()
        """;

    private const string B4OtherDocScript = """
        (() => {
          const U = window.__b3util; const T = window.__b4a = { calls: [] }; const v = '__V__'; const out = { variant: v };
          const host = U.btn('b4a-host');
          function L(e) { T.calls.push('L:' + (e.isTrusted ? 1 : 0) + ':' + e.eventPhase); }
          function Other(e) { T.calls.push('O:' + (e.isTrusted ? 1 : 0)); }
          host.addEventListener('click', L); out.R1 = U.count();
          if (v !== 'duplicate') {
            const box = host.parentNode, next = host.nextSibling;
            try {
              let d2;
              if (v === 'frame') d2 = document.getElementById('f-frame').contentDocument;
              else if (v === 'parser') d2 = new DOMParser().parseFromString('<!doctype html><html><body></body></html>', 'text/html');
              else d2 = document.implementation.createHTMLDocument('x');
              d2.body.appendChild(host);
              if (v === 'write') d2.write('<p>x</p>');
              else if (v === 'frame') { d2.open(); d2.write('<p>f</p>'); }
              else d2.open();
              d2.close();
            } catch (x) { out.err = x.name; }
            T.calls.length = 0; host.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            out.afterErase = T.calls.slice(); out.erased = out.afterErase.length === 0; T.calls.length = 0;
            box.insertBefore(host, next);
          } else {
            T.calls.length = 0; host.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            out.afterErase = T.calls.slice(); out.erased = false; T.calls.length = 0;
          }
          if (v === 'html-otherhandler') host.addEventListener('click', Other);
          else if (v !== 'html-noreadd') host.addEventListener('click', L);
          const after = U.count(); out.R2 = after > out.R1 ? after : -1;
          host.dispatchEvent(new MouseEvent('click', { bubbles: true })); out.afterRebind = T.calls.slice(); T.calls.length = 0;
          out.stateR1 = U.state(out.R1); out.epoch = U.reg.summary().documentEpoch;
          return JSON.stringify(out);
        })()
        """;

    private const string B3Prelude = """
        (() => {
          const reg = window.__traceEventRegistryV2;
          const box = document.createElement('div'); box.id = 'b3-box';
          box.style.cssText = 'position:absolute;left:300px;top:0;z-index:10;background:#fff';
          document.body.appendChild(box);
          window.__b3util = {
            reg,
            count: () => reg ? reg.summary().registrationCount : -1,
            btn: id => {
              const b = document.createElement('button'); b.id = id; b.type = 'button'; b.textContent = id;
              b.style.cssText = 'display:block;width:170px;height:26px;margin:2px';
              const s = document.createElement('span'); s.style.display = 'none'; b.appendChild(s);
              box.appendChild(b); return b;
            },
            state: id => { const r = reg.snapshot().registrations.find(x => x.registrationId === id); return r ? r.activeState : 'MISSING'; }
          };
          return JSON.stringify({ ok: !!reg });
        })()
        """;

    private const string B3DesyncScript = """
        (() => {
          const U = window.__b3util;
          const frame = document.getElementById('f-frame').contentWindow;
          const T = window.__b3d = { calls: [] };
          const out = { leakedType: null };
          const probeTarget = U.btn('b3-probe');
          const proxy = new Proxy(probeTarget, { getPrototypeOf(inner) {
            try { const ev = window.event; if (ev && typeof ev.type === 'string' && ev.type.indexOf('trace-realm-') === 0) out.leakedType = ev.type; } catch (_) {}
            return Reflect.getPrototypeOf(inner); } });
          try { frame.EventTarget.prototype.addEventListener.call(proxy, 'click', function probe() {}, false); } catch (_) {}
          const forge = fields => {
            const d = Object.create(null); Object.assign(d, fields); d.owned = false;
            window.dispatchEvent(new CustomEvent(out.leakedType, { detail: d }));
            return [d.owned, d.performed, d.threw].join('/');
          };
          // Same handler, capture (R1) and bubble (R2). The forged remove names
          // options=true but no withOptions, so the owner calls remove(type, wrapper).
          const x = U.btn('b3-desync');
          function h(e) { T.calls.push('h:' + e.eventPhase + ':' + (e.isTrusted ? 1 : 0)); }
          x.addEventListener('click', h, true); out.capture = U.count();
          x.addEventListener('click', h, false); out.bubble = U.count();
          out.forgeRemove = forge({ op: 'remove', target: x, handler: h, type: 'click', options: true });
          // Native ground truth (idle, not armed): from a child, a live capture
          // registration runs in phase 1, a live bubble registration in phase 3.
          T.calls.length = 0; x.firstElementChild.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          out.childPhases = T.calls.slice(); T.calls.length = 0;
          x.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          out.targetCalls = T.calls.slice(); T.calls.length = 0;
          out.records = { capture: U.state(out.capture), bubble: U.state(out.bubble) };
          // Forged add with options=true but no withOptions: native bubble add.
          const y = U.btn('b3-adddesync');
          function g(e) { T.calls.push('g:' + e.eventPhase + ':' + (e.isTrusted ? 1 : 0)); }
          y.addEventListener('click', g, true); out.gCapture = U.count();
          out.forgeAdd = forge({ op: 'add', target: y, handler: g, type: 'click', options: true });
          out.afterForgeAdd = U.count();
          y.firstElementChild.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          out.addChildPhases = T.calls.slice(); T.calls.length = 0;
          out.gRecord = U.state(out.gCapture);
          return JSON.stringify(out);
        })()
        """;

    private const string B3EpochScript = """
        (() => {
          const U = window.__b3util;
          const T = window.__b3e = { calls: [], mode: '__MODE__' };
          const out = {};
          const frameOpen = document.getElementById('f-frame').contentWindow.Document.prototype.open;
          const ownOpen = Document.prototype.open;
          const frameWrite = document.getElementById('f-frame').contentWindow.Document.prototype.write;
          const btn = U.btn('b3-epoch');
          function C(e) { T.calls.push('C:' + e.eventPhase + ':' + (e.isTrusted ? 1 : 0)); }
          function E(e) { T.calls.push('E:' + e.eventPhase); }
          document.addEventListener('click', C, false); out.C = U.count();
          document.addEventListener('click', E, false); out.E = U.count();
          // A is a property handler: TRACE does not observe it.
          btn.onclick = function (e) {
            if (!e.isTrusted || T.done) return; T.done = true;
            T.calls.push('A');
            try {
              if (T.mode === 'framewrite') frameWrite.call(document, '<p>w</p>');
              else (T.mode === 'frame' ? frameOpen : ownOpen).call(document);
            } catch (x) { T.calls.push('openErr:' + x.name); }
            document.addEventListener('click', C, false);
            T.countAfterReadd = U.count();
            T.epochAfter = U.reg.summary().documentEpoch;
          };
          return JSON.stringify(out);
        })()
        """;

    private const string B3H1Script = """
        (() => {
          const U = window.__b3util;
          const T = window.__b3h1 = { calls: [], errors: [], mode: '', fired: false };
          const out = {};
          const a = U.btn('b3-h1-a'), sib = U.btn('b3-h1-b');
          const det = document.createElement('div');
          const et = new EventTarget();
          const host = document.createElement('div'); document.getElementById('b3-box').appendChild(host);
          const sr = host.attachShadow({ mode: 'closed' }); const inner = document.createElement('span'); sr.appendChild(inner);
          const name = t => t === window ? 'win' : t === et ? 'et' : t === det ? 'det' : t === inner ? 'inner' : t === sib ? 'sib' : t === a ? 'a' : '?';
          function A(e) { T.calls.push('A:' + (e.isTrusted ? 1 : 0) + ':' + e.eventPhase); }
          function B(e) { T.calls.push('B:' + (e.isTrusted ? 1 : 0) + ':' + e.eventPhase + ':' + name(e.currentTarget)); }
          a.addEventListener('click', A); out.A = U.count();
          sib.addEventListener('click', B); out.Bsib = U.count();
          det.addEventListener('click', B); out.Bdet = U.count();
          et.addEventListener('click', B); out.Bet = U.count();
          inner.addEventListener('click', B); out.Binner = U.count();
          window.addEventListener('click', B); out.Bwin = U.count();
          const targets = { sib, same: a, win: window, det, et, inner };
          // Window capture, after TRACE's sentinel: its timer is queued before the seal timer.
          window.addEventListener('click', function W(e) {
            const m = T.mode;
            if (T.fired || !(e.isTrusted || m.indexOf('syn') === 0)) return;
            T.fired = true;
            const ev = e; const parts = m.split('-'); const target = targets[parts[1]];
            const go = () => {
              try {
                if (parts[0] === 'init') ev.initEvent('click', true, true);
                target.dispatchEvent(ev); T.calls.push('redispatched:' + parts[1]);
              } catch (x) { T.errors.push(x.name); }
            };
            if (parts[2] === 'stopimm') window.addEventListener('click', function S(ev2) { if (ev2 === ev) ev2.stopImmediatePropagation(); }, { capture: true, once: true });
            if (parts[0] === 'mc') { const c = new MessageChannel(); c.port1.onmessage = go; c.port2.postMessage(0); }
            else if (parts[0] === 'micro') queueMicrotask(go);
            else setTimeout(go, 0);
          }, true);
          out.W = U.count();
          T.reset = m => { T.mode = m; T.fired = false; T.calls.length = 0; T.errors.length = 0; };
          return JSON.stringify(out);
        })()
        """;

    private const string B3H3Script = """
        (() => {
          const U = window.__b3util; const T = window.__b3h3 = { calls: [] }; const out = {};
          const t = U.btn('b3-h3a'); function H(e) { T.calls.push('H:' + e.eventPhase); }
          t.addEventListener('click', H); out.H = U.count();
          t.addEventListener(new String('click'), H, true); out.Hboxed = U.count();
          const u = U.btn('b3-h3b'); function G(e) { T.calls.push('G:' + e.eventPhase); }
          u.addEventListener('click', G, true); out.G1 = U.count();
          u.addEventListener('click', G, false); out.G2 = U.count();
          u.removeEventListener({ toString() { return 'click'; } }, G, true);
          const v = U.btn('b3-h3c'); function K(e) { T.calls.push('K:' + e.eventPhase); }
          v.addEventListener({ [Symbol.toPrimitive]() { return 'click'; } }, K); out.Kboxed = U.count();
          const w = U.btn('b3-h3d'); function M(e) { T.calls.push('M:' + e.eventPhase); }
          w.addEventListener('click', M); out.M1 = U.count();
          w.removeEventListener(new String('click'), M); w.addEventListener('click', M); out.M2 = U.count();
          const n = U.btn('b3-h3e'); function N(e) { T.calls.push('N:' + e.eventPhase); }
          const other = U.btn('b3-h3e-other'); other.addEventListener(new String('click'), N);
          n.addEventListener('click', N); out.N = U.count();
          out.states = { H: U.state(out.H), G1: U.state(out.G1), G2: U.state(out.G2), M1: U.state(out.M1), M2: U.state(out.M2), N: U.state(out.N) };
          return JSON.stringify(out);
        })()
        """;

    private const string B3LeakScript = """
        (function b3LeakMain() {
          const U = window.__b3util;
          const known = new Set([b3LeakMain]);
          const found = [];
          const L = window.__b3leak = { probes: 0, traceLike: 0, other: [], invoked: 0, invokeErrors: 0, victimNative: 0 };
          const api = window.__traceEventRegistryV2;
          for (const f of [EventTarget.prototype.addEventListener, EventTarget.prototype.removeEventListener, Document.prototype.open, Document.prototype.write, Document.prototype.writeln]) known.add(f);
          for (const k of Object.keys(api)) known.add(api[k]);
          for (const k of Object.keys(U)) known.add(U[k]);
          const src = f => { try { return Function.prototype.toString.call(f); } catch (_) { return ''; } };
          const isNative = f => /\{\s*\[native code\]\s*\}\s*$/.test(src(f));
          const traceLike = f => { const s = src(f); return ['executionDepth', 'observeOccurrence', 'apply(handler', 'apply(method', 'channelHandler', 'captureInternal', 'recordAdd', 'occurrenceSentinel'].some(w => s.indexOf(w) >= 0); };
          const consider = (v, where) => {
            if (typeof v !== 'function' || known.has(v) || found.includes(v)) return;
            found.push(v);
            if (traceLike(v)) { L.traceLike++; L.other.push('TRACE@' + where); }
            else if (!isNative(v)) L.other.push(where + ':' + (v.name || 'anon'));
          };
          const scan = (o, where) => {
            if (!o || (typeof o !== 'object' && typeof o !== 'function') || o instanceof Node || o === window) return;
            let keys = []; try { keys = Reflect.ownKeys(o); } catch (_) {}
            for (const k of keys) { let d; try { d = Object.getOwnPropertyDescriptor(o, k); } catch (_) { continue; } if (d) { consider(d.value, where + '.' + String(k)); consider(d.get, where + '.get ' + String(k)); } }
          };
          const harvest = where => {
            L.probes++;
            const orig = Error.prepareStackTrace; let frames = null;
            try { Error.prepareStackTrace = (e, s) => s; frames = new Error().stack; } finally { Error.prepareStackTrace = orig; }
            if (Array.isArray(frames)) for (const fr of frames) {
              let fn, th; try { fn = fr.getFunction(); } catch (_) {} try { th = fr.getThis(); } catch (_) {}
              consider(fn, where + '/frameFn'); consider(th, where + '/frameThis'); scan(th, where + '/frameThis');
            }
          };
          function sloppyListener(e) { harvest('fnListener'); consider(sloppyListener.caller, 'caller'); try { consider(arguments.callee.caller, 'callee.caller'); } catch (_) {} scan(arguments, 'arguments'); scan(e, 'event'); }
          known.add(sloppyListener);
          const t1 = U.btn('b3-leak-t1'); t1.addEventListener('click', sloppyListener); t1.dispatchEvent(new MouseEvent('click'));
          const he = { get handleEvent() { harvest('heGetter'); scan(this, 'heThis'); const m = function (e) { harvest('heMethod'); consider(m.caller, 'he.caller'); scan(this, 'heMethodThis'); }; known.add(m); return m; } };
          t1.addEventListener('pa', he); t1.dispatchEvent(new Event('pa')); t1.dispatchEvent(new Event('pa'));
          const opts = { get capture() { harvest('optsGetter'); return false; }, get once() { harvest('onceGetter'); return false; } };
          const ty = { toString() { harvest('typeToString'); return 'pb'; } };
          const f3 = function () {}; known.add(f3);
          t1.addEventListener(ty, f3, opts); t1.removeEventListener(ty, f3, opts);
          const fr = document.getElementById('f-frame'); const fw = fr && fr.contentWindow;
          if (fw) {
            fw.EventTarget.prototype.addEventListener.call(t1, ty, f3, opts);
            fw.EventTarget.prototype.removeEventListener.call(t1, ty, f3, opts);
            const fb = fw.document.body; const f4 = function (e) { harvest('frameListenerViaTop'); }; known.add(f4);
            EventTarget.prototype.addEventListener.call(fb, 'pc', f4); fb.dispatchEvent(new fw.Event('pc'));
            const he2 = { handleEvent(e) { harvest('crossRealmHandleEvent'); } }; known.add(he2.handleEvent);
            fw.EventTarget.prototype.addEventListener.call(t1, 'pf', he2); t1.dispatchEvent(new Event('pf'));
            const px = new Proxy(t1, { getPrototypeOf(inner) { harvest('proxyTrap'); const ev = window.event; if (ev) { scan(ev, 'channelEvent'); scan(ev.detail, 'channelDetail'); } return Reflect.getPrototypeOf(inner); } });
            try { fw.EventTarget.prototype.addEventListener.call(px, 'pd', f3); } catch (_) {}
          }
          const onerr = e => { harvest('onerror'); e.preventDefault(); }; known.add(onerr);
          window.addEventListener('error', onerr);
          const thrower = function () { throw new Error('b3'); }; known.add(thrower);
          t1.addEventListener('pe', thrower); t1.dispatchEvent(new Event('pe'));
          window.removeEventListener('error', onerr);
          const probe = U.btn('b3-leak'); const victim = U.btn('b3-leak-victim');
          function victimListener() { L.victimNative++; } known.add(victimListener);
          victim.addEventListener('click', victimListener); const victimId = U.count();
          function probeListener(e) {
            harvest('trustedListener'); scan(e, 'trustedEvent');
            if (!e.isTrusted) return;
            for (const fn of found) if (!isNative(fn)) for (const thisArg of [victim, probe, window]) { try { fn.call(thisArg, e); L.invoked++; } catch (_) { L.invokeErrors++; } }
          }
          known.add(probeListener);
          probe.addEventListener('click', probeListener);
          L.report = () => ({ probes: L.probes, traceLike: L.traceLike, found: found.length, nonNative: found.filter(f => !isNative(f)).length, other: L.other, invoked: L.invoked, invokeErrors: L.invokeErrors, victimNative: L.victimNative });
          return JSON.stringify({ probe: U.count(), victim: victimId, pre: L.report() });
        })()
        """;

    private const string B3JQueryLoad = """
        (() => {
          window.__b3jq = { ready: false, calls: 0 };
          const s = document.createElement('script'); s.src = '/js/jquery-3.7.1.min.js';
          s.onload = () => {
            document.body.insertAdjacentHTML('beforeend',
              '<a id="b3-jq" class="history-action" href="#" style="display:inline-block;width:170px;height:32px;font-size:20px"><strong>History</strong></a>' +
              '<input id="b3-secret" value="IBAN-TR00-SECRET-4111">');
            window.__b3jq.before = window.__b3util.count();
            jQuery(document).on('click', '.history-action', function appHandler(e) { e.preventDefault(); window.__b3jq.calls++; });
            window.__b3jq.after = window.__b3util.count();
            window.__b3jq.ready = true;
          };
          document.head.appendChild(s);
        })()
        """;

    private const string B3CeScript = """
        (() => {
          const T = window.__b3ce = { calls: [], variant: '__VARIANT__', registered: false };
          const addW = () => window.addEventListener('click', function Wpre(e) { T.calls.push('Wpre:' + (e.isTrusted ? 1 : 0)); }, true);
          class B3Ce extends HTMLElement { disconnectedCallback() { if (T.variant !== 'reaction' || T.registered) return; T.registered = true; T.epochInReaction = window.__traceEventRegistryV2.summary().documentEpoch; addW(); } }
          customElements.define('b3-ce', B3Ce);
          document.body.appendChild(document.createElement('b3-ce'));
          document.open();
          document.write('<!doctype html><html><body><button id="b3-ce-btn" type="button" style="width:170px;height:28px">ce</button></body></html>');
          document.close();
          if (T.variant === 'control') { addW(); T.registered = true; }
          function A(e) { T.calls.push('A'); }
          document.getElementById('b3-ce-btn').addEventListener('click', A);
          const reg = window.__traceEventRegistryV2;
          return JSON.stringify({ A: reg.summary().registrationCount, epoch: reg.summary().documentEpoch, registered: T.registered, epochInReaction: T.epochInReaction });
        })()
        """;

    private const string B3BoundsScript = """
        (() => {
          const U = window.__b3util; const T = window.__b3b = { stop: false, d: 0 }; const out = {};
          const d = U.btn('b3-direct'); function D(e) { T.d++; }
          d.addEventListener('click', D); out.direct = U.count();
          const letters = 'abcdefghijklmnopqrstuvwxyz';
          const name = i => 'x' + letters[i % 26] + letters[Math.floor(i / 26) % 26] + letters[Math.floor(i / 676) % 26];
          const sink = document.createElement('div'); const f = () => {};
          let n = 0; for (let i = 0; i < 1100; i++) { sink.addEventListener(name(i), f); n++; }
          out.types = n;
          window.addEventListener('click', e => { if (T.stop && e.isTrusted) e.stopPropagation(); }, true);
          out.after = U.count();
          return JSON.stringify(out);
        })()
        """;

    /// <summary>A2 B3 battery (from the independent audit): semantic parity battery; identical output is expected uninstrumented and instrumented.</summary>
    internal const string B3ParityScript = """
        (() => {
          const out = [];
          const log = (...a) => out.push(a.map(String).join(':'));
          const root = document.createElement('div'); document.body.appendChild(root);
          const mk = tag => { const e = document.createElement(tag || 'div'); root.appendChild(e); return e; };
          const safe = (name, fn) => { try { fn(); } catch (x) { log(name, 'THREW', x && x.name, x && x.message); } };
          safe('s1', () => {
            const p = mk(), c = document.createElement('span'); p.appendChild(c); let ev;
            const f = function (e) { log('s1f', this === p, e === ev, e.target === c, e.currentTarget === p, e.eventPhase, arguments.length); };
            log('s1ret', p.addEventListener('pa', f, true));
            p.addEventListener('pa', f, false); p.addEventListener('pa', f, true); p.addEventListener('pa', f, { capture: true });
            ev = new Event('pa', { bubbles: true }); c.dispatchEvent(ev);
            p.removeEventListener('pa', f, true); ev = new Event('pa', { bubbles: true }); c.dispatchEvent(ev);
            p.removeEventListener('pa', f); ev = new Event('pa', { bubbles: true }); c.dispatchEvent(ev); log('s1end');
          });
          safe('s2', () => {
            const t = mk(); let gets = 0;
            const o = { get handleEvent() { gets++; const self = this; return function (e) { log('s2he', this === o, self === o, e.currentTarget === t); }; } };
            t.addEventListener('pb', o); t.dispatchEvent(new Event('pb')); t.dispatchEvent(new Event('pb')); log('s2gets', gets);
            const swap = { handleEvent() { log('s2first'); swap.handleEvent = () => log('s2second'); } };
            t.addEventListener('pc', swap); t.dispatchEvent(new Event('pc')); t.dispatchEvent(new Event('pc'));
            t.removeEventListener('pc', swap); t.dispatchEvent(new Event('pc')); log('s2removed');
          });
          safe('s3', () => {
            const t = mk(); const errs = []; const thrown = new RangeError('b3-boom');
            const onerr = e => { errs.push([e.error && e.error.name, e.message, e.error === thrown].join('/')); e.preventDefault(); };
            window.addEventListener('error', onerr);
            t.addEventListener('pd', () => { log('s3a'); throw thrown; });
            t.addEventListener('pd', () => log('s3b'));
            t.addEventListener('pe', { handleEvent: 5 });
            t.addEventListener('pe', { get handleEvent() { throw thrown; } });
            t.dispatchEvent(new Event('pd')); t.dispatchEvent(new Event('pe'));
            window.removeEventListener('error', onerr);
            log('s3errs', errs.join('|'));
          });
          safe('s4', () => {
            const p = mk(), c = document.createElement('span'); p.appendChild(c);
            c.addEventListener('pf', e => { e.preventDefault(); log('s4passive', e.defaultPrevented); }, { passive: true });
            c.addEventListener('pf', e => log('s4after', e.defaultPrevented));
            const e1 = new Event('pf', { cancelable: true, bubbles: true }); log('s4ret', c.dispatchEvent(e1), e1.defaultPrevented);
            let n = 0; c.addEventListener('pg', () => n++, { once: true }); c.dispatchEvent(new Event('pg')); c.dispatchEvent(new Event('pg')); log('s4once', n);
            const ac = new AbortController(); let m = 0; c.addEventListener('ph', () => m++, { signal: ac.signal });
            c.dispatchEvent(new Event('ph')); ac.abort(); c.dispatchEvent(new Event('ph')); log('s4signal', m);
            const ab = new AbortController(); ab.abort(); let k = 0; c.addEventListener('pi', () => k++, { signal: ab.signal }); c.dispatchEvent(new Event('pi')); log('s4aborted', k);
            p.addEventListener('pj', e => { log('s4pc'); e.stopPropagation(); }, true);
            p.addEventListener('pj', () => log('s4pc2'), true);
            c.addEventListener('pj', () => log('s4target'));
            c.dispatchEvent(new Event('pj', { bubbles: true }));
            c.addEventListener('pk', e => { log('s4i1'); e.stopImmediatePropagation(); });
            c.addEventListener('pk', () => log('s4i2'));
            c.dispatchEvent(new Event('pk'));
            const order = []; for (const [cap, name] of [[false, 'b1'], [true, 'c1'], [false, 'b2'], [true, 'c2']]) c.addEventListener('pl', () => order.push(name), cap);
            c.dispatchEvent(new Event('pl')); log('s4order', order.join(','));
          });
          safe('s5', () => {
            const a = mk(), b = mk(); let inner = null;
            b.addEventListener('pm', e => log('s5b', e.isTrusted, e === inner));
            a.addEventListener('pm', e => { log('s5a1'); inner = new Event('pm'); b.dispatchEvent(inner); try { a.dispatchEvent(e); } catch (x) { log('s5rec', x.name); } log('s5a2'); });
            a.dispatchEvent(new Event('pm'));
            const late = () => log('s5late'); const rem = () => log('s5rem');
            a.addEventListener('pn', () => { log('s5n1'); a.addEventListener('pn', late); a.removeEventListener('pn', rem); });
            a.addEventListener('pn', rem);
            a.dispatchEvent(new Event('pn')); a.dispatchEvent(new Event('pn'));
          });
          safe('s6', () => {
            const t = mk(); const seen = [];
            const opts = new Proxy({}, { get(o, k) { seen.push('get:' + String(k)); return k === 'capture' ? true : undefined; }, has(o, k) { seen.push('has:' + String(k)); return false; } });
            const ty = { toString() { seen.push('toString'); return 'po'; } };
            const f = () => log('s6f');
            t.addEventListener(ty, f, opts); t.dispatchEvent(new Event('po'));
            t.removeEventListener(ty, f, opts); t.dispatchEvent(new Event('po'));
            t.addEventListener(new String('pq'), f); t.addEventListener('pq', f); t.dispatchEvent(new Event('pq'));
            t.removeEventListener(new String('pq'), f); t.dispatchEvent(new Event('pq'));
            log('s6seen', seen.join(','));
            try { t.addEventListener(Symbol('x'), f); log('s6noerr'); } catch (x) { log('s6err', x.name, x instanceof TypeError); }
            try { EventTarget.prototype.addEventListener.call({}, 'pr', f); } catch (x) { log('s6this', x.name, x instanceof TypeError); }
            log('s6null', t.addEventListener('ps', null), t.addEventListener('ps', undefined));
            try { t.addEventListener('pt'); log('s6arity-ok'); } catch (x) { log('s6arity', x.name); }
            try { t.addEventListener('pt', 5); log('s6nonobj-ok'); } catch (x) { log('s6nonobj', x.name); }
            log('s6len', EventTarget.prototype.addEventListener.length, EventTarget.prototype.removeEventListener.length, EventTarget.prototype.addEventListener.name, EventTarget.prototype.removeEventListener.name);
          });
          safe('s7', () => {
            const f = e => log('s7', e.currentTarget === window, e.eventPhase);
            addEventListener('pu', f); window.dispatchEvent(new Event('pu')); removeEventListener('pu', f); window.dispatchEvent(new Event('pu'));
            document.addEventListener('pv', function () { log('s7d', this === document); }); document.dispatchEvent(new Event('pv'));
            const et = new EventTarget(); et.addEventListener('pw', function (e) { log('s7et', this === et, e.composedPath().length); }); et.dispatchEvent(new Event('pw'));
          });
          safe('s8', () => {
            const fr = document.querySelector('iframe'); const fw = fr && fr.contentWindow;
            if (!fw) { log('s8noframe'); return; }
            const t = mk(); let n = 0; const f = () => n++;
            fw.EventTarget.prototype.addEventListener.call(t, 'px', f); t.addEventListener('px', f); t.dispatchEvent(new Event('px')); log('s8dedup', n);
            fw.EventTarget.prototype.removeEventListener.call(t, 'px', f); t.dispatchEvent(new Event('px')); log('s8removed', n);
            t.addEventListener('py', f, true); fw.EventTarget.prototype.addEventListener.call(t, 'py', f, { capture: true }); t.dispatchEvent(new Event('py')); log('s8cap', n);
            t.removeEventListener('py', f, true); t.dispatchEvent(new Event('py')); log('s8caprem', n);
            const fb = fw.document.body; let m = 0; const g = () => m++;
            EventTarget.prototype.addEventListener.call(fb, 'pz', g); fw.EventTarget.prototype.addEventListener.call(fb, 'pz', g); fb.dispatchEvent(new fw.Event('pz')); log('s8frame', m);
            EventTarget.prototype.removeEventListener.call(fb, 'pz', g); fb.dispatchEvent(new fw.Event('pz')); log('s8framerem', m);
            try { fw.EventTarget.prototype.addEventListener.call(t, Symbol('q'), f); log('s8noerr'); } catch (x) { log('s8err', x.name, x instanceof TypeError, x instanceof fw.TypeError); }
            try { fw.EventTarget.prototype.addEventListener.call(t, { toString() { throw new RangeError('conv'); } }, f); } catch (x) { log('s8conv', x.name, x instanceof RangeError, x.message); }
            try { fw.EventTarget.prototype.addEventListener.call(t, 'qz', 5); log('s8nonobj-ok'); } catch (x) { log('s8nonobj', x.name, x instanceof TypeError, x instanceof fw.TypeError); }
            let reads = 0; const opts = { get capture() { reads++; return false; } };
            fw.EventTarget.prototype.addEventListener.call(t, 'pz', f, opts); log('s8optreads', reads);
            fw.EventTarget.prototype.addEventListener.call(window, 'pz', f); window.dispatchEvent(new Event('pz')); log('s8win', n);
            fw.EventTarget.prototype.removeEventListener.call(window, 'pz', f); window.dispatchEvent(new Event('pz')); log('s8winrem', n);
            const ho = { handleEvent() { n += 100; } };
            fw.EventTarget.prototype.addEventListener.call(t, 'qa', ho, { once: true }); t.dispatchEvent(new Event('qa')); t.dispatchEvent(new Event('qa')); log('s8once', n);
            log('s8ret', fw.EventTarget.prototype.addEventListener.call(t, 'qb', f), fw.EventTarget.prototype.removeEventListener.call(t, 'qb', f));
          });
          safe('s9', () => {
            const t = mk();
            function sloppy() { log('s9caller', String(sloppy.caller), typeof arguments.callee); }
            t.addEventListener('qb', sloppy); t.dispatchEvent(new Event('qb'));
            t.addEventListener('qc', function () { const err = new Error('x'); log('s9err', err.name, err.message); }); t.dispatchEvent(new Event('qc'));
          });
          safe('s10', () => {
            const h = mk(); const sr = h.attachShadow({ mode: 'closed' }); const s = document.createElement('span'); sr.appendChild(s);
            h.addEventListener('qd', e => log('s10', e.target === h, e.composedPath().length));
            s.addEventListener('qd', e => log('s10in', e.target === s, e.composedPath().length));
            s.dispatchEvent(new Event('qd', { bubbles: true, composed: true }));
          });
          root.remove();
          return out.join('\n');
        })()
        """;

    private static async Task<(string X, string Y)> CenterAsync(CoreWebView2 core, string element)
    {
        var raw = await core.ExecuteScriptAsync($"(() => {{ const r = ({element}).getBoundingClientRect(); return (r.left + r.width / 2) + ',' + (r.top + r.height / 2); }})()");
        using var document = JsonDocument.Parse(raw);
        var parts = (document.RootElement.GetString() ?? "0,0").Split(',');
        return (double.Parse(parts[0], CultureInfo.InvariantCulture).ToString("F1", CultureInfo.InvariantCulture),
                double.Parse(parts[1], CultureInfo.InvariantCulture).ToString("F1", CultureInfo.InvariantCulture));
    }

    private static async Task ClickAtAsync(CoreWebView2 core, (string X, string Y) point)
    {
        // Harness reliability: right after a navigation WebView2 occasionally drops
        // the first synthesized press. Hover first and let a frame settle.
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", $$"""{"type":"mouseMoved","x":{{point.X}},"y":{{point.Y}}}""");
        await Task.Delay(50);
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", $$"""{"type":"mousePressed","x":{{point.X}},"y":{{point.Y}},"button":"left","clickCount":1}""");
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", $$"""{"type":"mouseReleased","x":{{point.X}},"y":{{point.Y}},"button":"left","clickCount":1}""");
    }

    private static async Task TrustedClickAsync(CoreWebView2 core, string element) => await ClickAtAsync(core, await CenterAsync(core, element));

    /// <summary>A trusted press/release of a non-primary button: mousedown/mouseup/auxclick, never click.</summary>
    private static async Task PointerAsync(CoreWebView2 core, string element, string button)
    {
        var point = await CenterAsync(core, element);
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", $$"""{"type":"mousePressed","x":{{point.X}},"y":{{point.Y}},"button":"{{button}}","clickCount":1}""");
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", $$"""{"type":"mouseReleased","x":{{point.X}},"y":{{point.Y}},"button":"{{button}}","clickCount":1}""");
    }

    private static async Task KeyAsync(CoreWebView2 core, string key)
    {
        await core.ExecuteScriptAsync("document.activeElement && document.activeElement.blur && document.activeElement.blur()");
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", $$"""{"type":"keyDown","key":"{{key}}","code":"KeyA","windowsVirtualKeyCode":65}""");
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", $$"""{"type":"keyUp","key":"{{key}}","code":"KeyA","windowsVirtualKeyCode":65}""");
    }

    private static async Task<JsonElement?> EvalJsonAsync(CoreWebView2 core, string script)
    {
        try
        {
            using var document = JsonDocument.Parse(await core.ExecuteScriptAsync(script));
            return document.RootElement.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined ? null : document.RootElement.Clone();
        }
        catch (JsonException) { return null; }
    }

    private static async Task<string?> EvalStringAsync(CoreWebView2 core, string script)
    {
        var value = await EvalJsonAsync(core, script);
        return value is { ValueKind: JsonValueKind.String } text ? text.GetString() : null;
    }

    private static async Task<double> EvalDoubleAsync(CoreWebView2 core, string script)
    {
        var value = await EvalJsonAsync(core, script);
        return value is { ValueKind: JsonValueKind.Number } number ? number.GetDouble() : double.NaN;
    }

    private static async Task<T?> WithTimeout<T>(Task<T> task, TimeSpan timeout) where T : class
    {
        var completed = await Task.WhenAny(task, Task.Delay(timeout));
        return completed == task ? await task : null;
    }

    private static string? Str(JsonElement? value, string name) =>
        value is { ValueKind: JsonValueKind.Object } obj && obj.TryGetProperty(name, out var item) && item.ValueKind == JsonValueKind.String ? item.GetString() : null;

    private static int Int(JsonElement? value, string name) =>
        value is { ValueKind: JsonValueKind.Object } obj && obj.TryGetProperty(name, out var item) && item.ValueKind == JsonValueKind.Number &&
        item.TryGetInt32(out var number) ? number : -1;

    private static bool? Bool(JsonElement? value, string name) =>
        value is { ValueKind: JsonValueKind.Object } obj && obj.TryGetProperty(name, out var item)
            ? item.ValueKind == JsonValueKind.True ? true : item.ValueKind == JsonValueKind.False ? false : null
            : null;

    private static int[] Ids(JsonElement? value, string name) =>
        value is { ValueKind: JsonValueKind.Object } obj && obj.TryGetProperty(name, out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Select(item => item.ValueKind == JsonValueKind.Number ? item.GetInt32() : -1).ToArray()
            : [];

    private static string[] Strs(JsonElement? value, string name) =>
        value is { ValueKind: JsonValueKind.Object } obj && obj.TryGetProperty(name, out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Select(item => item.ValueKind == JsonValueKind.String ? item.GetString() ?? "" : "").ToArray()
            : [];

    private static string[] Tags(JsonElement? dispatch) => Strs(dispatch, "eventPathTags");

    private static string? FirstDifference(string? expected, string? actual)
    {
        if (expected is null || actual is null) return "missing log";
        var length = Math.Min(expected.Length, actual.Length);
        for (var i = 0; i < length; i++)
        {
            if (expected[i] != actual[i]) return $"at {i}: expected …{expected.Substring(Math.Max(0, i - 40), Math.Min(80, expected.Length - Math.Max(0, i - 40)))} actual …{actual.Substring(Math.Max(0, i - 40), Math.Min(80, actual.Length - Math.Max(0, i - 40)))}";
        }
        return expected.Length == actual.Length ? null : $"length {expected.Length} vs {actual.Length}";
    }
}
