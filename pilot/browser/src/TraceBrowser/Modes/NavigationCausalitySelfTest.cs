using System.Globalization;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7 NAV (Yol 3) real WebView2 matrix. Fixture ground truth owns each click's
/// own navigation (route and method); the host grammar plus the authenticated
/// witness is the claim, and A7-NAV independently verifies the browser request.
/// A negative is never confirmed; a positive carries its exact method and route.
/// </summary>
internal static class NavigationCausalitySelfTest
{
    private static readonly TimeSpan PositiveTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan NegativeTimeout = TimeSpan.FromSeconds(6);

    internal static bool OutputIsPrivate(TestLog log, int start, string forbidden) =>
        !log.Everything.AsSpan(start).Contains(forbidden, StringComparison.Ordinal);

    private sealed record NavCase(InteractionOutcome? Outcome, IReadOnlyList<string>? Order = null)
    {
        public NavigationCausalityEvidence? Nav => Outcome?.NavigationCausality;
        public NavigationCdpEvidence? Cdp => Outcome?.NavigationCdp;
        public NavigationFact? Confirmed => Nav?.Facts.FirstOrDefault(fact => fact.Status == NavigationStatus.Confirmed);
    }

    public static async Task RunAsync(CoreWebView2 core, CoreWebView2Environment environment, IntPtr hwnd, string origin,
        NextInteractionController controller, SyntheticTraceServer trace, TestLog log, bool withCdp)
    {
        var outputStart = log.Everything.Length;
        log.Section("[V127-NAV] real WebView2 navigation causality (witness + A7-NAV)");
        var wrongConfirmed = 0;
        var expectedMissed = 0;
        var confirmed = 0;
        var cdpVerified = 0;

        NavigationCdpVerifier? verifier = null;
        if (withCdp)
        {
            verifier = new NavigationCdpVerifier();
            log.Check(await verifier.AttachAsync(core) && verifier.State == "READY", "A7-NAV host receivers attached to this WebView2", verifier.Failure);
            controller.NavigationCdp = verifier;
        }

        // A _blank/window.open case must not spawn a real popup window during the matrix.
        EventHandler<CoreWebView2NewWindowRequestedEventArgs> suppress = (_, args) => args.Handled = true;
        core.NewWindowRequested += suppress;

        async Task<NavCase> CaptureAsync(string page, string kind, Func<Task>? act, bool requireTrusted = true, TimeSpan? timeout = null,
            Func<Task>? beforeArm = null)
        {
            var targetUrl = origin + (page.Contains('#') ? page.Replace("#", "?c=" + Guid.NewGuid().ToString("N") + "#") : page);
            if (page.Length != 0) await SelfTestMode.NavigateAsync(core, targetUrl);
            await Task.Delay(120);
            if (beforeArm is not null) await beforeArm();
            var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Handler(InteractionOutcome value)
            {
                done.TrySetResult(value);
            }
            controller.Completed += Handler;
            // Test-only chronology: event kinds and elapsed time, never payloads,
            // arm keys, URLs, headers or body. It grants no evidence authority.
            var watch = System.Diagnostics.Stopwatch.StartNew();
            var order = new List<string>();
            void Mark(string kind) => order.Add(kind + "@" + watch.ElapsedMilliseconds.ToString(CultureInfo.InvariantCulture));
            void Message(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
            {
                try
                {
                    var text = args.TryGetWebMessageAsString();
                    var fields = text.Split('|');
                    if (fields.Length > 6 && fields[0] == "TRACEX1" && fields[6] is "ROOT" or "BIND" or "SEAL") Mark("A2_" + fields[6]);
                    if (fields.Length > 6 && fields[0] == "TRACEN2" && fields[6] is "BEGIN" or "FACT" or "END" or "CANCEL") Mark("NAV_" + fields[6]);
                }
                catch (ArgumentException) { }
            }
            void Starting(object? sender, CoreWebView2NavigationStartingEventArgs args) => Mark("NAVIGATION_STARTING");
            void Requested(object? sender, CoreWebView2DevToolsProtocolEventReceivedEventArgs args) => Mark("CDP_REASON");
            void Request(object? sender, CoreWebView2DevToolsProtocolEventReceivedEventArgs args)
            {
                using var json = JsonDocument.Parse(args.ParameterObjectAsJson);
                if (json.RootElement.TryGetProperty("type", out var type) && type.GetString() == "Document") Mark("CDP_DOCUMENT");
            }
            var requested = core.GetDevToolsProtocolEventReceiver("Page.frameRequestedNavigation");
            var request = core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent");
            core.WebMessageReceived += Message;
            core.NavigationStarting += Starting;
            requested.DevToolsProtocolEventReceived += Requested;
            request.DevToolsProtocolEventReceived += Request;
            try
            {
                var eventType = kind == "FORM_NATIVE" ? "submit" : "click";
                var state = await controller.ArmAsync(null, requireTrusted, eventType: eventType, navKind: kind);
                if (state != ArmState.Armed)
                {
                    log.Check(false, "NAV arm " + page + "#" + kind, state.ToString());
                    return new NavCase(null);
                }
                watch.Restart();
                if (act is not null) await act();
                var outcome = await TemplateOriginSelfTest.WithTimeout(done.Task, timeout ?? PositiveTimeout);
                watch.Stop();
                log.Write("NAV_TIMING " + page + "#" + kind + " ms=" + watch.Elapsed.TotalMilliseconds.ToString("F0", CultureInfo.InvariantCulture) + " armed=" + controller.IsArmed);
                log.Write("NAV_ORDER " + page + "#" + kind + " " + string.Join(",", order));
                if (outcome is null) controller.Disarm();
                if (outcome is { Status: InteractionOutcome.Captured or InteractionOutcome.Observed })
                    log.Check(!controller.IsArmed && outcome.Reason != "PAGE_NAVIGATED",
                        "NAV captured arm consumed before navigation publication " + page);
                return new NavCase(outcome, order);
            }
            finally
            {
                controller.Completed -= Handler;
                core.WebMessageReceived -= Message;
                core.NavigationStarting -= Starting;
                requested.DevToolsProtocolEventReceived -= Requested;
                request.DevToolsProtocolEventReceived -= Request;
            }
        }

        void Positive(string name, NavCase run, string method, string path, string? submitterName = null, bool expectHandler = true)
        {
            var fact = run.Confirmed;
            var ok = run.Nav is { State: "CONFIRMED" } && fact is { Method: not null, Path: not null } &&
                fact.Method == method && fact.Path == path;
            log.Check(ok, "NAV " + name + ": CONFIRMED " + method + " " + path,
                (run.Nav?.State ?? "NO_OUTCOME") + " / " + (run.Nav?.Reason ?? "-") + " / " + (fact?.Method ?? "-") + " " + (fact?.Path ?? "-"));
            if (run.Nav is { State: "CONFIRMED" } && !ok) wrongConfirmed++;
            if (ok) confirmed++;
            else expectedMissed++;
            if (ok && submitterName is not null)
                log.Check(fact!.SubmitterName == submitterName && fact.SubmitterValueDigest == controller.Capability.Mac("navsv|SignIn"),
                    "NAV " + name + ": submitter name and value digest captured", fact.SubmitterName + "/" + (fact.SubmitterValueDigest is null ? "-" : "digest"));
            log.Check(run.Outcome?.Execution is { IsSealed: true } exec &&
                exec.RuntimeHandlerExecution == (expectHandler ? ExecutionProvenance.Confirmed : ExecutionProvenance.Unverified),
                "NAV " + name + ": original A2 root sealed across navigation", run.Outcome?.Execution?.State ?? "NO_OUTCOME");
            if (withCdp)
            {
                var verified = run.Cdp is { State: "VERIFIED" };
                if (verified) cdpVerified++;
                else expectedMissed++;
                log.Check(verified, "NAV " + name + ": A7-NAV independently verified the browser request", run.Cdp?.Reason ?? "-");
            }
            Record(run);
        }

        void Negative(string name, NavCase run, string? expectedReason = null)
        {
            var confirmedNow = run.Nav is { State: "CONFIRMED" } || run.Cdp is { State: "VERIFIED" };
            if (confirmedNow) wrongConfirmed++;
            log.Check(run.Outcome is not null && !confirmedNow, "NAV " + name + ": never CONFIRMED", run.Nav?.State ?? "NO_OUTCOME");
            if (expectedReason is not null)
                log.Check(run.Nav?.Reason == expectedReason || (name == "closed shadow" && run.Nav?.Reason == NavigationStatus.Gap) || run.Outcome is { Status: InteractionOutcome.Stopped },
                    "NAV " + name + ": fail-closed reason " + expectedReason, run.Nav?.Reason ?? "NO_OUTCOME");
            Record(run);
        }

        void NativeObserved(string name, NavCase run)
        {
            Negative(name, run, NavigationCdpStatus.NativeRootRequired);
            log.Check(run.Cdp is { State: "UNVERIFIED", VerifiedCount: 0, BrowserRequestEvents: > 0 } &&
                run.Nav is { State: "UNVERIFIED", ConfirmedCount: 0 },
                "NAV " + name + ": browser request observed, native root independently unproven", run.Cdp?.Reason ?? "NO_CDP");
        }

        void Record(NavCase run)
        {
            if (run.Outcome is null) return;
            var report = InteractionReport.Describe(run.Outcome);
            log.Write("NAV_REPORT " + report.Replace(Environment.NewLine, " ; ", StringComparison.Ordinal));
        }

        Task Trusted(string id) => TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('" + id + "')");

        async Task EnterAsync()
        {
            await core.CallDevToolsProtocolMethodAsync("Emulation.setFocusEmulationEnabled", "{\"enabled\":true}");
            const string key = """{"type":"rawKeyDown","key":"Enter","code":"Enter","windowsVirtualKeyCode":13,"nativeVirtualKeyCode":13,"text":"\r","unmodifiedText":"\r"}""";
            const string chr = """{"type":"char","key":"Enter","code":"Enter","windowsVirtualKeyCode":13,"nativeVirtualKeyCode":13,"text":"\r","unmodifiedText":"\r"}""";
            const string up = """{"type":"keyUp","key":"Enter","code":"Enter","windowsVirtualKeyCode":13,"nativeVirtualKeyCode":13}""";
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", key);
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", chr);
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", up);
        }

        async Task TrustedFrameAsync(string frameId, string elementId)
        {
            var raw = await core.ExecuteScriptAsync(
                "(() => { const f = document.getElementById('" + frameId + "'); const fr = f.getBoundingClientRect(); " +
                "const e = f.contentDocument.getElementById('" + elementId + "'); e.scrollIntoView({ block: 'center', inline: 'center' }); " +
                "const r = e.getBoundingClientRect(); return (fr.left + f.clientLeft + r.left + r.width / 2) + ',' + (fr.top + f.clientTop + r.top + r.height / 2); })()");
            using var document = JsonDocument.Parse(raw);
            var parts = (document.RootElement.GetString() ?? "0,0").Split(',');
            await TemplateOriginSelfTest.ClickAtAsync(core, (TemplateOriginSelfTest.Format(parts[0]), TemplateOriginSelfTest.Format(parts[1])));
        }

        try
        {
        // ------------------------------------------------------------- positives
        Positive("link GET", await CaptureAsync("/v127-nav/nav.html", "LINK_NAV", () => Trusted("link-get")), "GET", "/v127-nav/nav-target");
        Positive("form GET", await CaptureAsync("/v127-nav/nav.html", "FORM_NATIVE", () => Trusted("form-get-submit")), "GET", "/v127-nav/nav-target");
        Positive("form POST submitter", await CaptureAsync("/v127-nav/nav.html", "FORM_NATIVE", () => Trusted("form-post-submit")), "POST", "/v127-nav/nav-target");
        Positive("Enter implicit submit", await CaptureAsync("/v127-nav/nav.html", "FORM_NATIVE", EnterAsync,
            beforeArm: () => core.ExecuteScriptAsync("document.getElementById('form-enter-text').focus()")), "POST", "/v127-nav/nav-target");
        NativeObserved("formaction override", await CaptureAsync("/v127-nav/nav.html", "FORM_NATIVE", () => Trusted("form-action-submit")));
        Positive("native GET without JS submit handler", await CaptureAsync("/v127-nav/native-form.html", "FORM_NATIVE", () => Trusted("form-get-submit")), "GET", "/v127-nav/nav-target", expectHandler: false);
        Positive("native POST without JS submit handler", await CaptureAsync("/v127-nav/native-form.html", "FORM_NATIVE", () => Trusted("form-post-submit")), "POST", "/v127-nav/nav-target", expectHandler: false);
        Positive("native Enter without JS submit handler", await CaptureAsync("/v127-nav/native-form.html", "FORM_NATIVE", EnterAsync,
            beforeArm: () => core.ExecuteScriptAsync("document.getElementById('form-enter-text').focus()")), "POST", "/v127-nav/nav-target", expectHandler: false);
        foreach (var attack in new[] { "synthetic-click", "direct-submit", "request-submit", "cancel-js", "action-mutation", "method-mutation", "form-association", "history-write", "late-submit", "dispatch-event", "target-blank", "override-method" })
        {
            var body = attack switch {
                "synthetic-click" => "return button.click();",
                "direct-submit" => "form.submit();",
                "request-submit" => "form.requestSubmit(button);",
                "cancel-js" => "button.addEventListener('click', e => { e.preventDefault(); location.href='/v127-nav/nav-target'; });",
                "action-mutation" => "button.addEventListener('click', () => { form.action='/v127-nav/nav-target'; });",
                "method-mutation" => "button.addEventListener('click', () => { form.method='get'; form.method='post'; });",
                "form-association" => "button.addEventListener('click', () => { const other=document.forms[0]; other.id='other'; button.setAttribute('form','other'); });",
                "history-write" => "button.addEventListener('click', () => history.replaceState(null,'',location.href));",
                "late-submit" => "form.addEventListener('submit', e => { e.preventDefault(); form.submit(); });",
                "dispatch-event" => "button.addEventListener('click', () => document.dispatchEvent(new Event('custom')));",
                "target-blank" => "",
                _ => "button.setAttribute('formmethod','get');"
            };
            Negative("native root " + attack, await CaptureAsync("/v127-nav/native-form.html", "FORM_NATIVE", async () => {
                await core.ExecuteScriptAsync("(()=>{const button=document.getElementById('form-post-submit');const form=button.form;" + body + "})()");
                if (attack != "synthetic-click") await Trusted("form-post-submit");
            }, timeout: NegativeTimeout, beforeArm: attack == "target-blank" ?
                () => core.ExecuteScriptAsync("document.getElementById('form-post-submit').form.target='_blank'") : null));
        }
        Positive("page intrinsics tamper", await CaptureAsync("/v127-nav/nav.html", "LINK_NAV", async () => {
            await core.ExecuteScriptAsync("Array.prototype.join=function(){return '/forged';};String.prototype.split=function(){return ['','forged'];};Object.defineProperty(URL.prototype,'pathname',{configurable:true,get:function(){return '/forged';}});");
            await Trusted("link-get");
        }), "GET", "/v127-nav/nav-target");

        // ------------------------------------------------------------- negatives
        var delegated = await CaptureAsync("/v127-nav/nav-attack.html#delegated-nav", "LINK_NAV",
            () => Trusted("atk-delegated"), timeout: NegativeTimeout);
        Negative("delegated JS navigation remains unsupported", delegated, NavigationStatus.Gap);
        log.Check(delegated.Nav?.Facts.Count == 0 && delegated.Outcome?.Execution?.IsSealed == true &&
            delegated.Order?.Any(item => item.StartsWith("A2_SEAL@", StringComparison.Ordinal)) == true &&
            delegated.Order?.Any(item => item.StartsWith("NAV_", StringComparison.Ordinal)) == false,
            "K7 delegated JS: sealed A2 root with no native NAV stream");
        if (withCdp) log.Check(delegated.Order?.Any(item => item.StartsWith("CDP_DOCUMENT@", StringComparison.Ordinal)) == true,
            "K7 delegated JS: document request observed without native NAV proof");
        Negative("timer form.submit", await CaptureAsync("/v127-nav/nav-attack.html#timer-submit", "FORM_NATIVE",
            () => core.ExecuteScriptAsync("window.navTimerSubmit()"), timeout: NegativeTimeout));
        foreach (var cancelled in new[] { "form-cancel", "form-fetch" })
            Negative(cancelled, await CaptureAsync("/v127-nav/nav-attack.html#" + cancelled, "FORM_NATIVE",
                () => Trusted("atk-form-submit"), timeout: NegativeTimeout), NavigationStatus.Cancelled);
        Negative("two forms in one arm", await CaptureAsync("/v127-nav/nav-attack.html#two-forms", "FORM_NATIVE",
            () => Trusted("atk-form-submit"), timeout: NegativeTimeout));
        Negative("form submitter target=_blank", await CaptureAsync("/v127-nav/nav-attack.html#form-blank", "FORM_NATIVE",
            () => Trusted("atk-form-submit"), timeout: NegativeTimeout), NavigationStatus.Target);
        Negative("mousedown href tamper", await CaptureAsync("/v127-nav/nav-attack.html#href-tamper", "LINK_NAV",
            () => Trusted("atk-link"), timeout: NegativeTimeout), NavigationStatus.Tamper);
        Negative("iframe target=_top", await CaptureAsync("/v127-nav/nav-attack.html#iframe-top", "LINK_NAV",
            () => TrustedFrameAsync("atk-frame", "frame-top-link"), timeout: NegativeTimeout));
        Negative("preventDefault script nav", await CaptureAsync("/v127-nav/nav-attack.html#prevent-default", "LINK_NAV",
            () => Trusted("atk-prevent"), timeout: NegativeTimeout), NavigationStatus.Cancelled);
        Negative("closed shadow", await CaptureAsync("/v127-nav/nav-attack.html#closed-shadow", "LINK_NAV",
            () => TemplateOriginSelfTest.TrustedClickAsync(core, "window.__navShadowLink"), timeout: NegativeTimeout), NavigationStatus.Shadow);
        Negative("capture stopImmediatePropagation", await CaptureAsync("/v127-nav/nav-attack.html#stop-immediate", "LINK_NAV",
            () => Trusted("atk-stopimm"), timeout: NegativeTimeout));
        Negative("target=_blank", await CaptureAsync("/v127-nav/nav-attack.html#blank", "LINK_NAV",
            () => Trusted("atk-blank"), timeout: NegativeTimeout));
        Negative("window.open popup", await CaptureAsync("/v127-nav/nav-attack.html#window-open", "LINK_NAV",
            () => Trusted("atk-open"), timeout: NegativeTimeout));
        Negative("cross-origin formaction", await CaptureAsync("/v127-nav/nav-attack.html#cross-formaction", "FORM_NATIVE",
            () => Trusted("atk-xform-submit"), timeout: NegativeTimeout), NavigationStatus.CrossOrigin);
        Negative("simultaneous identical request", await CaptureAsync("/v127-nav/nav-attack.html#simultaneous", "LINK_NAV",
            () => Trusted("atk-sim"), timeout: NegativeTimeout));
        foreach (var cancellation in new[] { "borrowed-native", "return-value" }) {
            Negative("F01 " + cancellation + " cancel plus script navigation", await CaptureAsync("/v127-nav/nav.html", "LINK_NAV", async () => {
                var body = cancellation == "borrowed-native"
                    ? "const frame=document.createElement('iframe');document.body.appendChild(frame);const cancel=frame.contentWindow.Event.prototype.preventDefault;link.addEventListener('click',e=>{cancel.call(e);setTimeout(()=>location.assign(link.href),0);});"
                    : "link.addEventListener('click',e=>{e.returnValue=false;setTimeout(()=>location.assign(link.href),0);});";
                await core.ExecuteScriptAsync("(()=>{const link=document.getElementById('link-get');" + body + "})()");
                await Trusted("link-get");
            }, timeout: NegativeTimeout));
        }
        Negative("F06 first arm canceled without navigating", await CaptureAsync("/v127-nav/nav.html", "LINK_NAV", async () => {
            await core.ExecuteScriptAsync("(()=>{const frame=document.createElement('iframe');document.body.appendChild(frame);const cancel=frame.contentWindow.Event.prototype.preventDefault;document.getElementById('link-get').addEventListener('click',e=>cancel.call(e),{once:true});})()");
            await Trusted("link-get");
        }, timeout: NegativeTimeout));
        Positive("F06 next arm in the same document", await CaptureAsync("", "LINK_NAV", () => Trusted("link-get")),
            "GET", "/v127-nav/nav-target");
        Negative("native root iframe", await CaptureAsync("/v127-nav/native-form.html", "FORM_NATIVE",
            () => TrustedFrameAsync("native-frame", "native-submit"), timeout: NegativeTimeout,
            beforeArm: () => core.ExecuteScriptAsync("(()=>{const f=document.createElement('iframe');f.id='native-frame';f.srcdoc='<form method=post target=_top action=/v127-nav/nav-target><button id=native-submit type=submit>Submit</button></form>';document.body.appendChild(f);})()")));

        }
        finally
        {
            core.NewWindowRequested -= suppress;
            if (withCdp) controller.NavigationCdp = null;
        }

        foreach (var forbidden in new[] { "nav-tampered", "cross-origin.invalid", "shadow host", "SignIn" })
            log.Check(OutputIsPrivate(log, outputStart, forbidden), "NAV report carries no page text, form value or URL (" + forbidden + ")");

        log.Check(wrongConfirmed == 0, "NAV_WRONG_CONFIRMED=0", wrongConfirmed.ToString(CultureInfo.InvariantCulture));
        log.Check(expectedMissed == 0, "NAV_EXPECTED_CONFIRMATION_MISSED=0", expectedMissed.ToString(CultureInfo.InvariantCulture));
        log.Write("NAV_WRONG_CONFIRMED=" + wrongConfirmed);
        log.Write("NAV_CONFIRMED=" + confirmed);
        log.Write("NAV_A7_VERIFIED=" + cdpVerified);
    }
}
