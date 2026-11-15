using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// `TRACE_BROWSER.exe --self-test` (V10 section 22).
///
/// A real WebView2 acceptance run against loopback synthetic content, using the
/// production capture logic, the production HTTP client and the production evidence
/// rendering. It needs no operator interaction and reaches no network.
/// </summary>
internal static class SelfTestMode
{
    private static readonly TimeSpan CaptureTimeout = TimeSpan.FromSeconds(20);

    public static int Run()
    {
        ConsoleHost.WriteLine("TRACE_BROWSER_SELF_TEST");

        if (WebView2Runtime.DetectVersion() is not { } version)
        {
            ConsoleHost.WriteLine("TRACE_STOPPED");
            ConsoleHost.WriteLine("WEBVIEW2_RUNTIME_NOT_AVAILABLE");
            return 3;
        }

        ConsoleHost.WriteLine($"WEBVIEW2_VERSION={version}");

        var log = new TestLog();
        var exitCode = 1;

        var application = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var web = new WebView2();
        var window = new Window
        {
            Title = "TRACE Browser self-test",
            Width = 900,
            Height = 620,
            WindowStartupLocation = WindowStartupLocation.CenterScreen,
            Content = web
        };

        window.Loaded += async (_, _) =>
        {
            try
            {
                exitCode = await RunAsync(web, log);
            }
            catch (Exception error)
            {
                log.Check(false, "self-test completed without an unexpected error", error.GetType().Name);
                exitCode = 1;
            }
            finally
            {
                try
                {
                    web.Dispose();
                }
                catch (InvalidOperationException)
                {
                    // Already torn down.
                }

                window.Close();
                application.Shutdown();
            }
        };

        application.Run(window);

        ConsoleHost.WriteLine("");
        ConsoleHost.WriteLine($"PASSED={log.Passed}");
        ConsoleHost.WriteLine($"FAILED={log.Failed}");
        ConsoleHost.WriteLine(exitCode == 0 ? "SELF_TEST_PASS" : "SELF_TEST_FAIL");
        return exitCode;
    }

    private static async Task<int> RunAsync(WebView2 web, TestLog log)
    {
        var trace = new SyntheticTraceServer();
        using var server = new LoopbackHttpServer(trace.Handle);
        using var profile = SessionProfile.CreateEphemeral();

        log.Section("[1] loopback synthetic server");
        log.Check(server.Port > 0, "temporary local HTTP page is serving");

        log.Section("[2] real WebView2 environment");
        var environment = await CoreWebView2Environment.CreateAsync(null, profile.Path);
        await web.EnsureCoreWebView2Async(environment);
        var core = web.CoreWebView2;
        // Failure evidence is bounded to native enum/code fields, never page data.
        core.ProcessFailed += (_, failure) => log.Write($"SELF_TEST_PROCESS_FAILED kind={failure.ProcessFailedKind} reason={failure.Reason} exit={failure.ExitCode}");
        environment.BrowserProcessExited += (_, failure) => log.Write($"SELF_TEST_BROWSER_EXIT kind={failure.BrowserProcessExitKind}");
        Ui.BrowserPolicy.Apply(core);
        if (Environment.GetEnvironmentVariable("TRACE_CONFIDENCE_E2E_PLAN") is not null)
        {
            Window.GetWindow(web).Activate();
            web.Focus();
            return await ConfidenceE2E.RunAsync(core, log);
        }
        if (Environment.GetEnvironmentVariable("TRACE_UI_SOURCE_WEBVIEW_FOCUS") == "1")
        {
            await UiSourceDocumentSelfTest.RunAsync(core, log);
            return log.Failed == 0 ? 0 : 1;
        }
        await JqueryRuntimeIdentitySelfTest.RunAsync(core, log);
        if (Environment.GetEnvironmentVariable("TRACE_JQ_RUNTIME_TEST_FOCUS") == "1")
        {
            return log.Failed == 0 ? 0 : 1;
        }
        var v1Focus = Environment.GetEnvironmentVariable("TRACE_A2_V1_FOCUS");
        if (v1Focus == "DISPATCH")
        {
            await NavigateAsync(core, server.Origin + "/plain.html");
            var probe = await EvalStringAsync(core, """
                (() => {
                  const proto = EventTarget.prototype;
                  const native = proto.dispatchEvent;
                  const target = new EventTarget();
                  let nativeStack = '', wrappedStack = '';
                  let second = false;
                  target.addEventListener('trace-probe', () => {
                    if (second) wrappedStack = new Error().stack;
                    else nativeStack = new Error().stack;
                  });
                  target.dispatchEvent(new Event('trace-probe'));
                  proto.dispatchEvent = function dispatchEvent() { return Reflect.apply(native, this, arguments); };
                  second = true;
                  target.dispatchEvent(new Event('trace-probe'));
                  const result = {
                    nativeFrames: nativeStack.split('\n').length,
                    wrappedFrames: wrappedStack.split('\n').length,
                    nativeMethodChanged: Function.prototype.toString.call(proto.dispatchEvent) !== Function.prototype.toString.call(native),
                    addedFrame: wrappedStack.split('\n').some(line => line.includes('dispatchEvent'))
                  };
                  proto.dispatchEvent = native;
                  return JSON.stringify(result);
                })()
                """);
            log.Write("DISPATCH_PARITY_PROBE=" + probe);
            log.Check(probe is not null, "uninstrumented WebView2 dispatch wrapper parity probe completed");
            return log.Failed == 0 ? 0 : 1;
        }
        if (v1Focus is "H1" or "H2" or "H3" or "ORDER" or "ACCEPTANCE" or "DOC" or "HOSTILE" or "B3" or "B4A" or "B4B" or "B4")
        {
            string? baseline = null;
            if (v1Focus == "B3")
            {
                // A2 B3 battery: uninstrumented WebView2 parity baseline.
                await NavigateAsync(core, server.Origin + "/v127-a2/a2-h2-forge.html?b3base=1");
                await Task.Delay(800);
                baseline = await EvalStringAsync(core, HandlerExecutionSelfTest.B3ParityScript);
                log.Write("B3_PARITY_BASELINE=" + (baseline ?? "-").Replace("\n", " ; ", StringComparison.Ordinal));
                log.Check(baseline is not null, "B3 uninstrumented WebView2 parity battery completed");
            }
            if (v1Focus == "H3")
            {
                await NavigateAsync(core, server.Origin + "/v127-a2/a2-h3.html");
                baseline = await EvalStringAsync(core, "JSON.stringify(window.__a2H3RunMatrix())");
                log.Check(baseline is not null, "H3 uninstrumented WebView2 matrix completed");
            }
            log.Check(await EventRegistrationController.InstallAsync(core), "V1 focused observer installed before instrumented navigation");
            using var focusedController = new NextInteractionController(core);
            var focusedHwnd = new System.Windows.Interop.WindowInteropHelper(Window.GetWindow(web)).Handle;
            await HandlerExecutionSelfTest.RunAsync(core, environment, focusedHwnd, server.Origin, focusedController, log, v1Focus, baseline);
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A1_KEY_BLUR_FOCUS") == "1")
        {
            log.Check(await EventRegistrationController.InstallAsync(core), "A1 KEY BLUR observer installed before navigation");
            using var keyBlurController = new NextInteractionController(core);
            var keyBlurHwnd = new System.Windows.Interop.WindowInteropHelper(Window.GetWindow(web)).Handle;
            Window.GetWindow(web).Activate();
            web.Focus();
            await KeyBlurSelfTest.RunAsync(core, keyBlurHwnd, server.Origin, keyBlurController, trace, log);
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A1_SELECT_FOCUS") == "1")
        {
            log.Check(await EventRegistrationController.InstallAsync(core), "A1 SELECT observer installed before navigation");
            Ui.PopupHost.Attach(core, environment, Window.GetWindow(web));
            using var selectController = new NextInteractionController(core);
            var selectHwnd = new System.Windows.Interop.WindowInteropHelper(Window.GetWindow(web)).Handle;
            Window.GetWindow(web).Activate();
            web.Focus();
            await SelectChangeSelfTest.RunAsync(core, selectHwnd, server.Origin, selectController, trace, log);
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A3_FOCUS") == "1")
        {
            // V12.7-A3 focused run: template origin matrix only.
            log.Check(await EventRegistrationController.InstallAsync(core), "A3 focused observer installed before instrumented navigation");
            using var a3Controller = new NextInteractionController(core);
            var a3Hwnd = new System.Windows.Interop.WindowInteropHelper(Window.GetWindow(web)).Handle;
            await TemplateOriginSelfTest.RunAsync(core, environment, a3Hwnd, server.Origin, a3Controller, trace, log);
            await ParseInertSelfTest.RunAsync(core, server.Origin, trace, log);
            if (Environment.GetEnvironmentVariable("TRACE_M2_SEQUENCE_FOCUS") == "1")
            {
                await DynamicAttributeSelfTest.RunAsync(core, environment, a3Hwnd, server.Origin, a3Controller, trace, log);
                await DynamicDomSelfTest.RunAsync(core, environment, a3Hwnd, server.Origin, a3Controller, trace, log);
            }
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A4_FOCUS") == "1")
        {
            // V12.7-A4 focused run: dynamic attribute matrix only.
            log.Check(await EventRegistrationController.InstallAsync(core), "A4 focused observer installed before instrumented navigation");
            using var a4Controller = new NextInteractionController(core);
            var a4Hwnd = new System.Windows.Interop.WindowInteropHelper(Window.GetWindow(web)).Handle;
            await DynamicAttributeSelfTest.RunAsync(core, environment, a4Hwnd, server.Origin, a4Controller, trace, log);
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A5_FOCUS") == "1")
        {
            // V12.7-A5 focused run: dynamic DOM provenance matrix only.
            log.Check(await EventRegistrationController.InstallAsync(core), "A5 focused observer installed before instrumented navigation");
            using var a5Controller = new NextInteractionController(core);
            var a5Hwnd = new System.Windows.Interop.WindowInteropHelper(Window.GetWindow(web)).Handle;
            await DynamicDomSelfTest.RunAsync(core, environment, a5Hwnd, server.Origin, a5Controller, trace, log);
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A8_FOCUS") == "1")
        {
            // V12.7-A8 focused run: live source authority matrix only.
            log.Check(await EventRegistrationController.InstallAsync(core), "A8 observer installed before navigation");
            using var a8Controller = new NextInteractionController(core);
            var a8Hwnd = new System.Windows.Interop.WindowInteropHelper(Window.GetWindow(web)).Handle;
            await LiveSourceAuthoritySelfTest.RunAsync(core, environment, a8Hwnd, server.Origin, a8Controller, trace, log);
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A7_FOCUS") == "1")
        {
            // V12.7-A7 focused run: browser-native CDP verification matrix only.
            log.Check(await EventRegistrationController.InstallAsync(core), "A7 observer installed before navigation");
            using var a7Controller = new NextInteractionController(core);
            var a7Hwnd = new System.Windows.Interop.WindowInteropHelper(Window.GetWindow(web)).Handle;
            await BrowserCdpVerificationSelfTest.RunAsync(core, environment, a7Hwnd, server.Origin, a7Controller, trace, log);
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_A6_FOCUS") == "1")
        {
            log.Check(await EventRegistrationController.InstallAsync(core), "A6 observer installed before navigation");
            using var a6Controller = new NextInteractionController(core);
            await NetworkCausalitySelfTest.RunAsync(core, server.Origin, a6Controller, trace, log);
            return log.Failed == 0 ? 0 : 1;
        }
        if (Environment.GetEnvironmentVariable("TRACE_NAV_FOCUS") == "1")
        {
            // V12.7 NAV focused run: live navigation causality with A7-NAV.
            log.Check(await EventRegistrationController.InstallAsync(core), "NAV observer installed before navigation");
            using var navController = new NextInteractionController(core);
            var navHwnd = new System.Windows.Interop.WindowInteropHelper(Window.GetWindow(web)).Handle;
            Window.GetWindow(web).Activate();
            web.Focus();
            await NavigationCausalitySelfTest.RunAsync(core, environment, navHwnd, server.Origin, navController, trace, log, withCdp: true);
            return log.Failed == 0 ? 0 : 1;
        }
        log.Check(await EventRegistrationController.InstallAsync(core), "A1 document-start registration observer installed before navigation");
        log.Check(!core.Settings.AreDevToolsEnabled, "DevTools disabled in the portable browser");
        log.Check(!core.Settings.AreHostObjectsAllowed, "no host object exposed to the page");

        log.Section("[3] navigate to the synthetic page");
        await NavigateAsync(core, server.Origin + "/");
        log.Check(core.Source.StartsWith(server.Origin, StringComparison.Ordinal), "synthetic page loaded");
        var registrationSummary = await EventRegistrationController.ReadSummaryAsync(core);
        log.Check(registrationSummary.Registrations > 0, "A1 observed a native listener before NEXT INTERACTION");
        log.Check(registrationSummary.Completeness != "COMPLETE", "A1 reports property/unknown-path coverage gaps");

        log.Section("[4] the page carries a 64 lowercase hex trace id");
        var attribute = await EvalStringAsync(core, "document.getElementById('pay').getAttribute('data-trace-id')");
        log.Check(TraceId.IsValid(attribute), "fixture data-trace-id matches the grammar");
        log.Check(attribute == SyntheticPage.TraceId, "fixture data-trace-id is the expected id");

        using var controller = new NextInteractionController(core);
        var captured = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        var outcomes = new List<InteractionOutcome>();
        controller.Completed += outcome =>
        {
            lock (outcomes) outcomes.Add(outcome);
            captured.TrySetResult(outcome);
        };

        log.Section("[5] arm NEXT INTERACTION with the production capture logic");
        var armed = await controller.ArmAsync(requireTrusted: false);
        log.Check(armed == ArmState.Armed, "armed", armed.ToString());
        log.Check(controller.IsArmed, "controller reports armed");

        log.Section("[6] perform a real DOM click inside WebView2");
        await core.ExecuteScriptAsync("document.getElementById('pay-label').click()");

        log.Section("[7] capture exactly one trace id");
        var outcome = await WithTimeout(captured.Task, CaptureTimeout);
        log.Check(outcome is not null, "a capture was reported");
        log.Check(outcome?.Status == InteractionOutcome.Captured, "outcome is CAPTURED", outcome?.Reason);
        log.Check(outcome?.TraceId == SyntheticPage.TraceId, "captured the element's exact trace id");
        log.Check(outcome?.Tag == "button", "captured the tag of the nearest data-trace-id ancestor", outcome?.Tag);
        log.Check(!controller.IsArmed, "disarmed automatically after one click");
        log.Observe("capturedTraceId", outcome?.TraceId);
        log.Observe("capturedTag", outcome?.Tag);

        var clickCount = await EvalStringAsync(core, "String(window.__clickCount)");
        log.Check(clickCount == "1", "the page saw exactly one real click", clickCount);

        log.Section("[8] query the local TRACE endpoint with the production client");
        using var client = new TraceServerClient(new Uri(server.Origin));
        client.Unlock(SyntheticTraceServer.Token);
        var ready = await client.CheckReadyAsync();
        log.Check(ready.Outcome == TraceOutcome.Ready, "server reports ready", ready.Reason);

        var query = await client.QueryInteractionAsync(outcome!.TraceId!);
        log.Check(query.Outcome == TraceOutcome.Slice, "evidence slice returned", query.Reason);
        log.Check(query.MatchCount == 1, "exactly one match", query.MatchCount.ToString());

        log.Section("[9] parse the response");
        log.Check(query.Evidence is not null, "slice parsed and validated");

        log.Section("[10] construct the evidence view model");
        var result = PilotTraceResultBuilder.Build(query.Evidence, outcome.TraceId!);
        log.Check(result is not null, "trace result built");
        var view = EvidenceView.Build(result!, outcome.Tag, outcome.TraceId);
        log.Check(view.Cards.Count(card => card.Kind == "node") == 6, "five evidence nodes plus the stop card",
            view.Cards.Count(card => card.Kind == "node").ToString());
        log.Check(view.Cards.Any(card => card.Type == "TRACE STOPPED"), "TRACE_STOPPED is rendered at the unproven edge");
        log.Check(view.Cards.All(card => card.Kind != "node" || card.State != "CONFIRMED" || card.Type != "TRACE STOPPED"),
            "the stop card is never shown as CONFIRMED");
        log.Observe("evidenceView", JsonSerializer.Serialize(view));

        log.Section("[11] a second click is not captured without re-arming");
        var before = OutcomeCount(outcomes);
        await core.ExecuteScriptAsync("document.getElementById('pay').click()");
        await Task.Delay(1200);
        log.Check(OutcomeCount(outcomes) == before, "no further capture without a new arm");
        var clickCountAfter = await EvalStringAsync(core, "String(window.__clickCount)");
        log.Check(clickCountAfter == "2", "the page did receive a second real click", clickCountAfter);

        log.Section("[12] navigation cancels an armed capture");
        var navigated = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        controller.Completed += o => navigated.TrySetResult(o);
        var rearmed = await controller.ArmAsync(requireTrusted: false);
        log.Check(rearmed == ArmState.Armed, "re-armed for the navigation test");
        await NavigateAsync(core, server.Origin + "/second.html");
        var cancel = await WithTimeout(navigated.Task, TimeSpan.FromSeconds(10));
        log.Check(cancel?.Status == InteractionOutcome.Stopped, "armed capture stopped by navigation");
        log.Check(cancel?.Reason == "PAGE_NAVIGATED", "reason is PAGE_NAVIGATED", cancel?.Reason);
        log.Check(!controller.IsArmed, "disarmed after navigation");

        log.Section("[13] back, forward and reload");
        // The navigation test above left the second page loaded, so there is real
        // history to walk.
        log.Check(core.CanGoBack, "history has a back entry");
        await NavigateBackAsync(core);
        log.Check(core.Source.EndsWith("/", StringComparison.Ordinal), "back returned to the first page", core.Source);
        log.Check(core.CanGoForward, "history has a forward entry");
        await NavigateForwardAsync(core);
        log.Check(core.Source.EndsWith("/second.html", StringComparison.Ordinal), "forward returned to the second page", core.Source);
        await ReloadAsync(core);
        log.Check(core.Source.EndsWith("/second.html", StringComparison.Ordinal), "reload stayed on the same page", core.Source);

        log.Section("[14] a page-initiated blocked scheme is refused");
        await NavigateAsync(core, server.Origin + "/");
        var beforeScheme = core.Source;
        await core.ExecuteScriptAsync("document.getElementById('badscheme').click()");
        await Task.Delay(1500);
        log.Check(core.Source == beforeScheme, "file: navigation from the page was cancelled", core.Source);

        log.Section("[15] a popup opens inside TRACE Browser on the same environment");
        var popups = new List<Ui.PopupWindow>();
        void OnPopupOpened(Ui.PopupWindow popup)
        {
            lock (popups) popups.Add(popup);
        }

        Ui.PopupHost.Opened += OnPopupOpened;
        Ui.PopupHost.Attach(core, environment, null);
        try
        {
            await core.ExecuteScriptAsync("document.getElementById('popup').click()");
            await Task.Delay(3000);

            Ui.PopupWindow? opened;
            lock (popups) opened = popups.FirstOrDefault();

            log.Check(opened is not null, "new-window request opened a TRACE Browser window");
            if (opened is not null)
            {
                log.Check(!opened.IsWebViewDevToolsEnabled, "the popup has DevTools disabled too");
                log.Check(opened.UsesEnvironment(environment), "the popup uses the same WebView2 environment");
                opened.Close();
            }
        }
        finally
        {
            Ui.PopupHost.Opened -= OnPopupOpened;
        }

        // ---------------------------------------------------------- BANK HOTFIX 010
        log.Section("[H010-1] server-rendered page: runtime locators from the local server");
        var (bindingsResult, bindings) = await client.GetUiBindingsAsync();
        log.Check(bindingsResult.Outcome == TraceOutcome.Ready && bindings.Count == 2, "two validated runtime locators", bindings.Count.ToString());

        async Task<InteractionOutcome?> ClickAsync(string page, string clickScript)
        {
            await NavigateAsync(core, server.Origin + page);
            var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Handler(InteractionOutcome o) => done.TrySetResult(o);
            controller.Completed += Handler;
            try
            {
                var state = await controller.ArmAsync(bindings, requireTrusted: false);
                if (state != ArmState.Armed) { log.Observe("armFailure", page + ":" + state); return null; }
                await core.ExecuteScriptAsync(clickScript);
                return await WithTimeout(done.Task, CaptureTimeout);
            }
            finally
            {
                controller.Completed -= Handler;
            }
        }

        log.Section("[H010-2] exact id + verified wwwroot script => traceId");
        var located = await ClickAsync("/razor.html", "document.getElementById('history-label').click()");
        log.Check(located?.Status == InteractionOutcome.Captured, "click inside the bound element is CAPTURED", located?.Reason);
        log.Check(located?.TraceId == SyntheticPage.RazorTraceId, "exact runtime-locator trace id");
        log.Check(located?.Binding == "RUNTIME_LOCATOR", "binding source is RUNTIME_LOCATOR", located?.Binding);
        log.Check(located?.Counters?.ScriptsVerified == true, "live script bytes verified in the page");
        log.Check(located?.Counters?.TraceIdElements == 0, "the page has no build-time data-trace-id");
        var razorQuery = await client.QueryInteractionAsync(located?.TraceId ?? SyntheticPage.UnknownTraceId);
        log.Check(razorQuery.Outcome == TraceOutcome.Slice && razorQuery.MatchCount == 1, "the local server answers the exact slice", razorQuery.Reason);
        log.Observe("razorCounters", located?.Counters?.Describe());

        log.Section("[H010-3] inline onclick + verified inline script => traceId");
        var inline = await ClickAsync("/razor.html", "document.querySelector('button[onclick]').click()");
        log.Check(inline?.Status == InteractionOutcome.Captured && inline.TraceId == SyntheticPage.RazorOnclickTraceId,
            "inline onclick element resolved exactly", inline?.Reason);

        log.Section("[H010-4] unbound element on an instrumented page => NO_TRACE_ID");
        var plain = await ClickAsync("/razor.html", "document.getElementById('btnPlain').click()");
        log.Check(plain?.Status == InteractionOutcome.Observed && plain.Reason == "NO_TRACE_ID", "click observed without source binding", plain?.Reason);

        log.Section("[H010-5] duplicate live id => LIVE_ELEMENT_NOT_UNIQUE");
        var duplicate = await ClickAsync("/razor-dup.html", "document.getElementById('history-label').click()");
        log.Check(duplicate?.Status == InteractionOutcome.Stopped && duplicate.Reason == "LIVE_ELEMENT_NOT_UNIQUE", "LIVE_ELEMENT_NOT_UNIQUE", duplicate?.Reason);

        log.Section("[H010-6] drifted script bytes => LIVE_SCRIPT_IDENTITY_UNVERIFIED");
        var drift = await ClickAsync("/razor-drift.html", "document.getElementById('history-label').click()");
        log.Check(drift?.Status == InteractionOutcome.Stopped && drift.Reason == "LIVE_SCRIPT_IDENTITY_UNVERIFIED", "LIVE_SCRIPT_IDENTITY_UNVERIFIED", drift?.Reason);

        log.Section("[H010-7] source attribute changed in the live page => no binding");
        var changed = await ClickAsync("/razor-changed.html", "document.getElementById('history-label').click()");
        log.Check(changed?.Status == InteractionOutcome.Observed && changed.Reason == "NO_TRACE_ID", "attribute mismatch never binds", changed?.Reason);

        log.Section("[H013-1] no markers or matching locators still captures one structural click");
        var bare = await ClickAsync("/plain.html", "document.getElementById('somethingElse').click()");
        log.Check(bare?.Status == InteractionOutcome.Observed && bare.Reason == "LIVE_PAGE_NOT_STATICALLY_INSTRUMENTED" && bare.TraceId is null,
            "unbound click observed without invented trace id", bare?.Reason);
        log.Check(bare?.TargetPath is { Length: > 0 }, "bounded structural position captured", bare?.TargetPath);
        log.Check(bare?.Counters is { TraceIdElements: 0, RuntimeLocatorElements: 0, ClickedHadTraceId: false, AncestorHadTraceId: false },
            "safe counters reported", bare?.Counters?.Describe());

        log.Section("[H013-2] strict page CSP does not block WebView2 host injection");
        var strict = await ClickAsync("/strict-csp.html", "document.getElementById('somethingElse').click()");
        log.Check(strict?.Status == InteractionOutcome.Observed && strict.Reason == "LIVE_PAGE_NOT_STATICALLY_INSTRUMENTED",
            "host-injected one-shot listener captured under script-src none", strict?.Reason);

        log.Section("[H013-3] production arm ignores synthetic page clicks");
        await NavigateAsync(core, server.Origin + "/plain.html");
        log.Check(await controller.ArmAsync(bindings) == ArmState.Armed, "production arm installed");
        await core.ExecuteScriptAsync("document.getElementById('somethingElse').click()");
        await Task.Delay(300);
        log.Check(controller.IsArmed, "untrusted synthetic click did not consume the arm");
        controller.Disarm();

        log.Section("[H010-9] V10 build-time attribute path unchanged");
        var v10 = await ClickAsync("/", "document.getElementById('pay-label').click()");
        log.Check(v10?.Status == InteractionOutcome.Captured && v10.TraceId == SyntheticPage.TraceId && v10.Binding == "BUILD_ATTRIBUTE",
            "data-trace-id still captured exactly", $"{v10?.Status}/{v10?.Reason}/{v10?.Binding}/{v10?.TraceId}");

        log.Section("[H013-5] frame focus fails closed without source binding");
        await NavigateAsync(core, server.Origin + "/frame.html");
        var frameDone = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        void FrameHandler(InteractionOutcome value) => frameDone.TrySetResult(value);
        controller.Completed += FrameHandler;
        try
        {
            log.Check(await controller.ArmAsync(bindings, requireTrusted: false) == ArmState.Armed, "frame case armed");
            await core.ExecuteScriptAsync("document.querySelector('iframe').focus()");
            var frameOutcome = await WithTimeout(frameDone.Task, TimeSpan.FromSeconds(3));
            log.Check(frameOutcome?.Status == InteractionOutcome.Stopped && frameOutcome.Reason == "LIVE_UNSUPPORTED_FRAME_CONTEXT",
                "same-origin frame is explicitly unsupported", frameOutcome?.Reason);
        }
        finally
        {
            controller.Completed -= FrameHandler;
            controller.Disarm();
        }

        using (var crossServer = new LoopbackHttpServer(_ => LoopbackResponse.Html(
            $"<html><body><iframe src=\"{server.Origin}/second.html\"></iframe></body></html>")))
        {
            await NavigateAsync(core, crossServer.Origin + "/");
            var crossRegistry = await EventRegistrationController.ReadSummaryAsync(core);
            log.Check(crossRegistry.Reasons.Contains("CROSS_ORIGIN_FRAME_UNSUPPORTED"),
                "A1 cross-origin frame is explicitly unsupported");
            var crossDone = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void CrossHandler(InteractionOutcome value) => crossDone.TrySetResult(value);
            controller.Completed += CrossHandler;
            try
            {
                log.Check(await controller.ArmAsync(bindings, requireTrusted: false) == ArmState.Armed, "cross-origin frame case armed");
                await core.ExecuteScriptAsync("document.querySelector('iframe').focus()");
                var crossOutcome = await WithTimeout(crossDone.Task, TimeSpan.FromSeconds(3));
                log.Check(crossOutcome?.Status == InteractionOutcome.Stopped && crossOutcome.Reason == "LIVE_UNSUPPORTED_FRAME_ORIGIN",
                    "cross-origin frame is explicitly unsupported", crossOutcome?.Reason);
            }
            finally
            {
                controller.Completed -= CrossHandler;
                controller.Disarm();
            }
        }

        log.Section("[H013-6] browser-dispatched trusted click captures once without build markers");
        await NavigateAsync(core, server.Origin + "/plain.html");
        var trustedDone = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        var trustedCount = 0;
        void TrustedHandler(InteractionOutcome value) { trustedCount++; trustedDone.TrySetResult(value); }
        controller.Completed += TrustedHandler;
        try
        {
            log.Check(await controller.ArmAsync(bindings) == ArmState.Armed, "production trusted arm ready");
            const string press = """{"type":"mousePressed","x":20,"y":20,"button":"left","clickCount":1}""";
            const string release = """{"type":"mouseReleased","x":20,"y":20,"button":"left","clickCount":1}""";
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", press);
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", release);
            var trusted = await WithTimeout(trustedDone.Task, CaptureTimeout);
            log.Check(trusted?.Status == InteractionOutcome.Observed && trusted.TraceId is null,
                "trusted click captured as UNVERIFIED without a trace id", trusted?.Reason);
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", press);
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", release);
            await Task.Delay(200);
            log.Check(trustedCount == 1, "second trusted click did not leave the page");
        }
        finally
        {
            controller.Completed -= TrustedHandler;
            controller.Disarm();
        }

        log.Section("[H013-4] Razor-style form click is observed before navigation");
        var form = await ClickAsync("/form.html", "document.getElementById('submit').click()");
        log.Check(form?.Status == InteractionOutcome.Observed && form.TraceId is null,
            "form submits after an unverified runtime capture", form?.Reason);

        // ------------------------------------------------------------- BANK V12.6
        log.Section("[V126-0] static structural locator set reaches the browser unchanged");
        log.Check(bindings.StaticCount == 10, "ten validated static locators", bindings.StaticCount.ToString());
        log.Check(bindings.StaticSetSha256 == SyntheticPage.StaticLocatorsSha256, "set SHA-256 equals the server's receipt", bindings.StaticSetSha256);
        // The previous case submits a form; let that navigation settle before the
        // V12.6 page is loaded, so every click below runs on the page it names.
        await Task.Delay(1500);
        await NavigateAsync(core, server.Origin + "/v126.html");
        var settled = await EvalStringAsync(core, "document.getElementById('approve-label') ? 'v126' : 'other'");
        log.Check(settled == "v126", "V12.6 synthetic page loaded", settled);

        // Hand-written oracle: expected runtime capture, structural state, source
        // confirmation. Source is never CONFIRMED on this path (no traceId, no
        // deployed-build authority).
        var oracle = new (string Case, string Click, string Structural, string? Raw, string? Actionable, int? Depth, string? LocatorId, string? Binding)[]
        {
            ("A strong -> unique button", "document.getElementById('approve-label').click()", StructuralMatch.Proven, "strong", "button", 1, SyntheticPage.LocatorApprove, null),
            ("B span -> unique link", "document.getElementById('details-label').click()", StructuralMatch.Proven, "span", "a", 1, SyntheticPage.LocatorDetails, null),
            ("C two identical static structures", "document.getElementById('confirmTwin').click()", "LIVE_STATIC_BINDING_AMBIGUOUS", "button", "button", 0, null, null),
            ("D dynamic id: no static locator", "document.getElementById('dynamic-label').click()", "LIVE_STATIC_BINDING_NOT_FOUND", "i", "button", 1, null, null),
            ("E jQuery direct binding", "document.getElementById('refresh-label').click()", StructuralMatch.Proven, "em", "div", 1, SyntheticPage.LocatorRefresh, "JQUERY_DIRECT"),
            ("F delegated binding", "document.getElementById('exportTrigger').click()", StructuralMatch.Proven, "span", "span", 0, SyntheticPage.LocatorExport, "JQUERY_DELEGATED"),
            ("ancestry-anchored button", "document.getElementById('tool-label').click()", StructuralMatch.Proven, "b", "button", 1, SyntheticPage.LocatorToolbar, null),
            ("inline onclick", "document.getElementById('limitsButton').click()", StructuralMatch.Proven, "button", "button", 0, SyntheticPage.LocatorLimits, "INLINE_ONCLICK"),
            ("no actionable ancestor", "document.getElementById('note-label').click()", "LIVE_ACTIONABLE_TARGET_NOT_FOUND", "em", null, null, null, null),
            ("nested actionable ancestors", "document.getElementById('inner-label').click()", "LIVE_ACTIONABLE_TARGET_AMBIGUOUS", "strong", "button", 1, null, null),
            ("live duplicate of a unique static locator", "document.getElementById('dupButton').click()", "LIVE_STATIC_BINDING_AMBIGUOUS", "button", "button", 0, null, null)
        };
        var wrongConfirmed = 0;
        foreach (var expected in oracle)
        {
            log.Section("[V126] " + expected.Case);
            var observed = await ClickAsync("/v126.html", expected.Click);
            var structural = observed?.Structural;
            log.Check(observed?.Status == InteractionOutcome.Observed && observed.TraceId is null,
                "runtime capture observed, no traceId invented", $"{observed?.Status}/{observed?.Reason}");
            log.Check(structural?.State == expected.Structural, "structural outcome " + expected.Structural, structural?.State);
            log.Check(structural?.RawTarget == expected.Raw && structural?.ActionableTarget == expected.Actionable && structural?.AncestorDepth == expected.Depth,
                "rawTarget / actionableTarget / ancestorDepth", $"{structural?.RawTarget}/{structural?.ActionableTarget}/{structural?.AncestorDepth}");
            log.Check(structural?.LocatorId == expected.LocatorId && structural?.Binding == expected.Binding,
                "exact locator identity", $"{structural?.LocatorId}/{structural?.Binding}");
            if (observed is not null)
            {
                var facts = InteractionReport.Evaluate(observed);
                log.Check(facts.LiveInteraction == "CONFIRMED", "LIVE INTERACTION: CONFIRMED");
                log.Check(facts.StructuralMatch == (expected.Structural == StructuralMatch.Proven ? "CONFIRMED" : "UNVERIFIED"),
                    "STATIC STRUCTURAL MATCH as expected", facts.StructuralMatch);
                log.Check(facts.BuildAuthority == "UNVERIFIED" && facts.BuildReason == InteractionReport.BuildIdUnavailable,
                    "DEPLOYED BUILD AUTHORITY: UNVERIFIED / LIVE_STATIC_BUILD_ID_UNAVAILABLE", facts.BuildReason);
                log.Check(facts.SourceChain == "UNVERIFIED", "SOURCE CHAIN: UNVERIFIED (never promoted)");
                if (facts.StructuralMatch == "CONFIRMED" && expected.Structural != StructuralMatch.Proven) wrongConfirmed++;
                if (facts.SourceChain == "CONFIRMED" || observed.Status == InteractionOutcome.Captured) wrongConfirmed++;
                log.Observe("v126Report", InteractionReport.Describe(observed));
            }
        }
        log.Section("[V126] WRONG CONFIRMED");
        log.Observe("v126WrongConfirmed", wrongConfirmed.ToString(System.Globalization.CultureInfo.InvariantCulture));
        log.Check(wrongConfirmed == 0, "WRONG CONFIRMED = 0", wrongConfirmed.ToString(System.Globalization.CultureInfo.InvariantCulture));

        log.Section("[V126] a server set without static locators: structural match unavailable, click still observed");
        var (_, withoutStatic) = await client.GetUiBindingsAsync();
        var noStatic = withoutStatic with { StaticJson = "[]", StaticCount = 0 };
        await NavigateAsync(core, server.Origin + "/v126.html");
        var noStaticDone = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        void NoStaticHandler(InteractionOutcome value) => noStaticDone.TrySetResult(value);
        controller.Completed += NoStaticHandler;
        try
        {
            log.Check(await controller.ArmAsync(noStatic, requireTrusted: false) == ArmState.Armed, "armed without static locators");
            await core.ExecuteScriptAsync("document.getElementById('approve-label').click()");
            var none = await WithTimeout(noStaticDone.Task, CaptureTimeout);
            log.Check(none?.Status == InteractionOutcome.Observed && none.Structural?.State == "LIVE_STATIC_LOCATORS_UNAVAILABLE",
                "LIVE_STATIC_LOCATORS_UNAVAILABLE, never a match", none?.Structural?.State);
        }
        finally
        {
            controller.Completed -= NoStaticHandler;
            controller.Disarm();
        }

        log.Section("[16] privacy: only tag and traceId leave the page");
        var everything = log.Everything;
        foreach (var secret in SyntheticPage.Secrets)
        {
            log.Check(!everything.Contains(secret, StringComparison.Ordinal),
                $"no page secret in browser output ({secret[..13]}...)");
        }

        log.Check(!everything.Contains("trace_secret_cookie", StringComparison.Ordinal), "no cookie name captured");
        log.Check(!everything.Contains("trace_secret_storage", StringComparison.Ordinal), "no localStorage key captured");
        log.Check(!everything.Contains(SyntheticTraceServer.Token, StringComparison.Ordinal), "token never printed");

        // The server saw the token as a header only; it must never be in a URL.
        lock (server.Requests)
        {
            log.Check(server.Requests.All(r => !r.Target.Contains("Token", StringComparison.OrdinalIgnoreCase) &&
                                               !r.Target.Contains(SyntheticTraceServer.Token, StringComparison.Ordinal)),
                "token never placed in a URL");
            log.Check(server.Requests.Any(r => r.Target.StartsWith("/__trace/pilot-interaction", StringComparison.Ordinal) &&
                                               r.Headers.ContainsKey("X-Trace-Token")),
                "interaction query carried the token as a header");
        }

        log.Section("[V127-A1] document-start registration before any click");
        await NavigateAsync(core, server.Origin + "/v127.html");
        var registryRaw = await core.ExecuteScriptAsync("window.__traceEventRegistryV2.snapshot()");
        using var registryDocument = JsonDocument.Parse(registryRaw);
        var registrations = registryDocument.RootElement.GetProperty("registrations").EnumerateArray().ToArray();
        var delegated = registrations.FirstOrDefault(item => item.TryGetProperty("delegatedSelector", out var selector) &&
            selector.ValueKind == JsonValueKind.String && selector.GetString() == ".history-action");
        log.Check(delegated.ValueKind != JsonValueKind.Object,
            "jQuery delegated selector is not inferred from an arbitrary global assignment");
        log.Check(registrations.Any(item => item.GetProperty("mechanism").GetString() == "NATIVE_ADD_EVENT_LISTENER" &&
            item.GetProperty("targetCategory").GetString() == "DOCUMENT"),
            "underlying native document listener observed without jQuery authority");
        log.Check(registrations.All(item => item.GetProperty("sourceAuthority").GetString() == "UNVERIFIED" &&
            item.GetProperty("sourceUrlHash").ValueKind == JsonValueKind.Null &&
            item.GetProperty("sourceLine").ValueKind == JsonValueKind.Null &&
            item.GetProperty("sourceColumn").ValueKind == JsonValueKind.Null),
            "registration source location and authority remain unavailable");
        log.Check(registrations.Any(item => item.GetProperty("mechanism").GetString() == "NATIVE_ADD_EVENT_LISTENER" &&
            item.GetProperty("targetCategory").GetString() == "ELEMENT"), "native direct registration observed before click");
        log.Check(await EvalStringAsync(core, "String(window.__a1Executed)") == "0", "no handler execution asserted");
        var frameRegistry = await EventRegistrationController.ReadSummaryAsync(core);
        log.Check(frameRegistry.Frames >= 2 && frameRegistry.Registrations >= 3,
            "same-origin iframe registrations counted independently");
        log.Check(frameRegistry.Completeness == "PARTIAL" &&
            frameRegistry.Reasons.Contains("JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE"),
            "jQuery global assignment gap is reported as PARTIAL with a reason code");
        log.Check(!frameRegistry.Reasons.Contains("INSTALLATION_TIMING_UNVERIFIED"),
            "top document and same-origin frame were instrumented at document start");
        log.Check(await EvalStringAsync(core,
            "window.frames[0].__traceEventRegistryV2.snapshot().registrations[0].frameId") == "top/0",
            "same-origin iframe has a bounded frame identity");
        var assignmentRaw = await core.ExecuteScriptAsync("""
            (() => {
              let getterCalls = 0;
              const candidate = { get event() { getterCalls++; throw new Error('APP_GETTER'); } };
              window.jQuery = candidate;
              window.$ = candidate;
              return { getterCalls, assignedIdentity: window.jQuery === candidate && window.$ === candidate };
            })()
            """);
        using var assignmentDocument = JsonDocument.Parse(assignmentRaw);
        log.Check(assignmentDocument.RootElement.GetProperty("getterCalls").GetInt32() == 0 &&
            assignmentDocument.RootElement.GetProperty("assignedIdentity").GetBoolean(),
            "B2-01 WebView2 global assignments preserve identity without invoking candidate getter");

        log.Section("[V127-A1] actual jQuery 3.7.1 registration paths");
        await NavigateAsync(core, server.Origin + "/v127-real-jquery.html");
        var realRaw = await core.ExecuteScriptAsync("window.__traceEventRegistryV2.snapshot()");
        using var realDocument = JsonDocument.Parse(realRaw);
        var jqueryRegistrations = realDocument.RootElement.GetProperty("registrations").EnumerateArray()
            .Where(item => item.GetProperty("mechanism").GetString() is "JQUERY_DIRECT" or "JQUERY_DELEGATED").ToArray();
        log.Check(jqueryRegistrations.Length == 0,
            "real jQuery application registrations are not asserted without safe authority");
        log.Check(realDocument.RootElement.GetProperty("eventRegistryCompleteness").GetString() == "PARTIAL" &&
            realDocument.RootElement.GetProperty("reasons").EnumerateArray().Any(item =>
                item.GetString() == "JQUERY_GLOBAL_VALUE_NOT_SAFELY_INSPECTABLE"),
            "real jQuery dynamic global observation remains explicitly partial");
        log.Check(await EvalStringAsync(core, "String(window.jQuery === window.$ && typeof window.jQuery === 'function')") == "true",
            "real jQuery globals retain their original identity");
        log.Check(await EvalStringAsync(core, "String(window.__a1RealExecuted)") == "0",
            "real jQuery test observed registrations without handler execution");

        // V12.7-A2: handler execution provenance on the same real WebView2.
        var hwnd = new System.Windows.Interop.WindowInteropHelper(Window.GetWindow(web)).Handle;
        await HandlerExecutionSelfTest.RunAsync(core, environment, hwnd, server.Origin, controller, log);
        Window.GetWindow(web).Activate();
        web.Focus();
        await SelectChangeSelfTest.RunAsync(core, hwnd, server.Origin, controller, trace, log);
        await KeyBlurSelfTest.RunAsync(core, hwnd, server.Origin, controller, trace, log);

        // V12.7-A3: template origin on the same real WebView2 (last: it overrides the synthetic ui-bindings snapshot).
        await TemplateOriginSelfTest.RunAsync(core, environment, hwnd, server.Origin, controller, trace, log);
        await ParseInertSelfTest.RunAsync(core, server.Origin, trace, log);

        // V12.7-A4: dynamic attribute provenance on the same real WebView2 (after A3; it serves its own fixture sets).
        await DynamicAttributeSelfTest.RunAsync(core, environment, hwnd, server.Origin, controller, trace, log);

        // V12.7-A5: dynamic DOM provenance on the same real WebView2 (last: it installs V8 callsite breakpoints on it).
        await DynamicDomSelfTest.RunAsync(core, environment, hwnd, server.Origin, controller, trace, log);
        await NetworkCausalitySelfTest.RunAsync(core, server.Origin, controller, trace, log);

        // V12.7 NAV: its own browser-native verification runs before the A7 matrix.
        await NavigationCausalitySelfTest.RunAsync(core, environment, hwnd, server.Origin, controller, trace, log, withCdp: true);

        // V12.7-A7: independent browser-native verification of A6 operations (last: it owns the Network/Runtime domains while armed).
        await BrowserCdpVerificationSelfTest.RunAsync(core, environment, hwnd, server.Origin, controller, trace, log);

        // V12.7-A8: live source authority of the A5/A6 claims (last: it serves its own fixture sets at root paths).
        await LiveSourceAuthoritySelfTest.RunAsync(core, environment, hwnd, server.Origin, controller, trace, log);
        controller.BrowserCdp = null;

        return log.Failed == 0 ? 0 : 1;
    }

    private static int OutcomeCount(List<InteractionOutcome> outcomes)
    {
        lock (outcomes) return outcomes.Count;
    }

    internal static async Task NavigateAsync(CoreWebView2 core, string url)
    {
        var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

        void Handler(object? sender, CoreWebView2NavigationCompletedEventArgs args)
        {
            core.NavigationCompleted -= Handler;
            done.TrySetResult(args.IsSuccess);
        }

        core.NavigationCompleted += Handler;
        core.Navigate(url);
        await WithTimeout(done.Task, TimeSpan.FromSeconds(30));
    }

    private static Task NavigateBackAsync(CoreWebView2 core) => HistoryStepAsync(core, core.GoBack);

    private static Task NavigateForwardAsync(CoreWebView2 core) => HistoryStepAsync(core, core.GoForward);

    private static Task ReloadAsync(CoreWebView2 core) => HistoryStepAsync(core, core.Reload);

    private static async Task HistoryStepAsync(CoreWebView2 core, Action step)
    {
        var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

        void Handler(object? sender, CoreWebView2NavigationCompletedEventArgs args)
        {
            core.NavigationCompleted -= Handler;
            done.TrySetResult(args.IsSuccess);
        }

        core.NavigationCompleted += Handler;
        step();
        await WithTimeout(done.Task, TimeSpan.FromSeconds(30));
    }

    private static async Task<string?> EvalStringAsync(CoreWebView2 core, string expression)
    {
        var raw = await core.ExecuteScriptAsync(expression);
        try
        {
            var element = JsonDocument.Parse(raw).RootElement;
            return element.ValueKind == JsonValueKind.String ? element.GetString() : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static async Task<T?> WithTimeout<T>(Task<T> task, TimeSpan timeout) where T : class
    {
        var completed = await Task.WhenAny(task, Task.Delay(timeout));
        return completed == task ? await task : null;
    }

    private static async Task<bool> WithTimeout(Task<bool> task, TimeSpan timeout)
    {
        var completed = await Task.WhenAny(task, Task.Delay(timeout));
        return completed == task && await task;
    }
}
