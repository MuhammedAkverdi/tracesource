using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>M2 positive oracle and the 26 original B1/B2 rejection regressions.</summary>
internal static class ParseInertSelfTest
{
    internal static async Task RunAsync(CoreWebView2 core, string origin, SyntheticTraceServer trace, TestLog log)
    {
        using var casesDoc = JsonDocument.Parse(SyntheticTraceServer.M2Resource("m2-cases.json"));
        using var regressions = JsonDocument.Parse(SyntheticTraceServer.M2Resource("b1-b2-regressions.json"));
        var oldRoute = trace.A8Route;
        var oldBindings = trace.UiBindingsBody;
        var oldLive = trace.LiveSourceAuthorityBody;
        var oldTemplates = trace.TemplateOriginsBody;
        // window.name survives same-origin navigations. The global-setter
        // adversary must not turn later independent probes into WINDOW_NAME vetoes.
        var oldWindowName = await TemplateOriginSelfTest.EvalStringAsync(core, "window.name") ?? "";
        var restoreWindowName = "window.name=" + JsonSerializer.Serialize(oldWindowName) + ";";
        var live = new LiveSourceVerifier();
        await live.AttachAsync(core);
        using var controller = new NextInteractionController(core) { LiveSource = live };
        var jquery = SyntheticTraceServer.M2Resource("jquery.min.js");
        string? policyScript = null;
        var total = 0; var wrong = 0; var missed = 0; var negative = 0;
        log.Section("[A3-M2] source AST/hash closure, real WebView2 and B1/B2 regressions");
        using var client = new TraceServerClient(new Uri(origin));
        client.Unlock(SyntheticTraceServer.Token);
        try
        {
            foreach (var c in casesDoc.RootElement.EnumerateArray().Concat(regressions.RootElement.EnumerateArray()))
            {
                await core.ExecuteScriptAsync(restoreWindowName);
                var id = c.GetProperty("id").GetString()!;
                var snapshot = c.GetProperty("snapshot").GetString()!;
                trace.UiBindingsBody = SyntheticTraceServer.UiBindings().Replace(SyntheticTraceServer.EvidenceSha256, snapshot, StringComparison.Ordinal);
                trace.TemplateOriginsBody = c.GetProperty("setBody").GetString();
                var hasPolicy = c.TryGetProperty("policyBody", out var policyBody) && !(c.TryGetProperty("noPolicy", out var noPolicy) && noPolicy.GetBoolean());
                trace.LiveSourceAuthorityBody = hasPolicy ? c.GetProperty("liveBody").GetString() : null;
                trace.A8Route = path => path switch
                {
                    "/m2-case.html" => new LoopbackResponse(200, c.GetProperty("html").GetString()!, "text/html; charset=utf-8"),
                    "/js/jquery.min.js" => new LoopbackResponse(200, jquery + (c.TryGetProperty("jqueryMismatch", out var mismatch) && mismatch.GetBoolean() ? "\nwindow.m2Mismatch=true;" : ""), "text/javascript; charset=utf-8"),
                    "/js/deferred.js" => new LoopbackResponse(200, "window.m2Deferred=true;", "text/javascript; charset=utf-8"),
                    ParseInertPolicy.Path when hasPolicy => new LoopbackResponse(200, policyBody.GetString()!),
                    _ => null
                };
                if (policyScript is not null) { core.RemoveScriptToExecuteOnDocumentCreated(policyScript); policyScript = null; }
                if (hasPolicy)
                {
                    var policy = await client.GetParseInertPolicyAsync(snapshot);
                    log.Check(policy is not null, id + " source policy validated");
                    if (policy is not null) policyScript = await ParseInertPolicy.InstallAsync(core, policy);
                }
                var (_, bindings) = await client.GetUiBindingsAsync();
                var set = await client.GetTemplateOriginsAsync(snapshot);
                controller.LiveSourceAuthority = () => client.GetLiveSourceAuthorityAsync(snapshot);
                await SelfTestMode.NavigateAsync(core, origin + "/m2-case.html");
                await Task.Delay(100);
                var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
                void Completed(InteractionOutcome outcome) => done.TrySetResult(outcome);
                controller.Completed += Completed;
                InteractionOutcome? result = null;
                var selectOpeningDeferred = false;
                try
                {
                    var arm = await controller.ArmAsync(bindings, true, set);
                    log.Check(arm == ArmState.Armed, id + " arm");
                    if (arm == ArmState.Armed)
                    {
                        var selector = c.GetProperty("selector").GetString()!;
                        // Some historical selectedcontent probes have no clickable
                        // clone on this engine. Count the missing oracle explicitly.
                        var exists = await TemplateOriginSelfTest.EvalStringAsync(core, "String(Boolean(" + selector + "))");
                        if (exists != "true")
                        {
                            log.Check(false, id + " regression target exists", "M2_ORACLE_TARGET_ABSENT");
                            continue;
                        }
                        await TemplateOriginSelfTest.TrustedClickAsync(core, selector);
                        result = await TemplateOriginSelfTest.WithTimeout(done.Task, TimeSpan.FromSeconds(12));
                        if (id == "d-selectedcontentScript" && result is null && controller.IsArmed &&
                            await TemplateOriginSelfTest.EvalStringAsync(core, "String(window.auditClickedTag)") == "select" &&
                            controller.StreamingAuthority is { } authority)
                        {
                            // Chromium retargets the selectedcontent clone click to
                            // its select. A1 now waits for change; retain this exact
                            // negative with a sealed host proof of no root/binding.
                            await core.ExecuteScriptAsync(CaptureScript.Seal(authority));
                            await Task.WhenAny(authority.Finished, Task.Delay(1000));
                            selectOpeningDeferred = authority.AckValid && authority.BoundTreeId is null &&
                                authority.Bodies.All(body => !body.StartsWith("ROOT|", StringComparison.Ordinal) && !body.StartsWith("BIND|", StringComparison.Ordinal)) &&
                                authority.Evaluate().RuntimeHandlerExecution != "CONFIRMED";
                            log.Check(selectOpeningDeferred, id + " SELECT_OPENING_CLICK_DEFERRED with native select target and unbound host stream");
                        }
                    }
                }
                finally { controller.Completed -= Completed; controller.Disarm(); }
                total++;
                var status = result?.TemplateOrigin?.PrimaryStatus;
                var confirmed = status == TemplateOriginStatus.Confirmed;
                var positive = hasPolicy && c.GetProperty("expected").GetString() == "confirmed";
                if (positive)
                {
                    if (!confirmed) missed++;
                    if (confirmed && (result!.TemplateOrigin!.Primary!.SourcePath != "case.html" || result.TemplateOrigin.Primary.StartLine != c.GetProperty("targetLine").GetInt32())) wrong++;
                }
                else { negative++; if (confirmed) wrong++; }
                log.Check((result is not null || selectOpeningDeferred) && (positive ? confirmed : !confirmed), id + " expected " + (positive ? "CONFIRMED" : "UNVERIFIED"),
                    status + "/" + result?.TemplateOrigin?.RuntimeObserverReason);
            }
            log.Check(wrong == 0, "M2 WRONG CONFIRMED = 0", wrong.ToString());
            log.Check(missed == 0, "M2 positive MISSED = 0", missed.ToString());
            log.Write($"M2_TOTAL={total} M2_NEGATIVE={negative} M2_WRONG_CONFIRMED={wrong} M2_MISSED={missed}");
        }
        finally
        {
            if (policyScript is not null) core.RemoveScriptToExecuteOnDocumentCreated(policyScript);
            await core.ExecuteScriptAsync(restoreWindowName);
            log.Check(await TemplateOriginSelfTest.EvalStringAsync(core, "window.name") == oldWindowName, "M2 restores browsing-context name");
            trace.A8Route = oldRoute; trace.UiBindingsBody = oldBindings;
            trace.LiveSourceAuthorityBody = oldLive; trace.TemplateOriginsBody = oldTemplates;
        }
    }
}
