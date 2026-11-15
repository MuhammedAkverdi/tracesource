using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

internal static class KeyBlurSelfTest
{
    public static async Task RunAsync(CoreWebView2 core, IntPtr hwnd, string origin, NextInteractionController controller,
        SyntheticTraceServer trace, TestLog log)
    {
        log.Section("[A1 KEY BLUR & SUBMIT] real WebView2 trusted keyboard interactions and realm security");

        var previousRoute = trace.A8Route;
        var positives = 0;
        var negatives = 0;
        var wrong = 0;
        var missed = 0;
        var realmMarkup = "";
        ExecutionAuthority? capturedAuthority = null;

        trace.A8Route = path => path switch
        {
            "/a1-key-blur" => LoopbackResponse.Html($$"""
                <!doctype html><html><head><meta charset="utf-8"></head><body>
                <form id="sub-form" data-trace-id="{{SyntheticPage.TraceId}}" action="/dummy" method="post">
                  <input id="sub-input" type="text" value="submit-val">
                  <button type="submit" id="sub-btn">Submit</button>
                </form>
                <input id="blur-input" data-trace-id="{{SyntheticPage.TraceId}}" type="text" value="blur-val">
                <textarea id="blur-area" data-trace-id="{{SyntheticPage.TraceId}}">area-val</textarea>
                <input id="change-input" data-trace-id="{{SyntheticPage.TraceId}}" type="text" value="change-val">
                <input id="change-enter" data-trace-id="{{SyntheticPage.TraceId}}" type="text" value="enter-val">
                <input id="next-input" type="text" value="next-val">
                <div id="realm-container">{{realmMarkup}}</div>
                <script>
                  window.keyBlurEvents = [];
                  const record = (name, e) => { window.keyBlurEvents.push(name); };
                  document.getElementById('sub-form').addEventListener('submit', e => { e.preventDefault(); record('form-submit', e); });
                  document.getElementById('blur-input').addEventListener('blur', e => record('blur-input', e));
                  document.getElementById('blur-area').addEventListener('blur', e => record('blur-area', e));
                  document.getElementById('change-input').addEventListener('change', e => record('change-input', e));
                  document.getElementById('change-enter').addEventListener('change', e => record('change-enter', e));
                </script>
                </body></html>
                """),
            _ => previousRoute?.Invoke(path)
        };

        try
        {
            async Task SendCdpKey(string key, int windowsVirtualKeyCode)
            {
                if (key == "Enter")
                {
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                        JsonSerializer.Serialize(new { type = "rawKeyDown", key = "Enter", code = "Enter", windowsVirtualKeyCode = 13 }));
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                        JsonSerializer.Serialize(new { type = "char", text = "\r", unmodifiedText = "\r" }));
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                        JsonSerializer.Serialize(new { type = "keyUp", key = "Enter", code = "Enter", windowsVirtualKeyCode = 13 }));
                }
                else
                {
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                        JsonSerializer.Serialize(new { type = "keyDown", key, code = key, windowsVirtualKeyCode }));
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                        JsonSerializer.Serialize(new { type = "keyUp", key, code = key, windowsVirtualKeyCode }));
                }
            }

            async Task SendCdpChar(char c)
            {
                var text = c.ToString();
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                    JsonSerializer.Serialize(new { type = "rawKeyDown", key = text, code = "Key" + char.ToUpperInvariant(c) }));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                    JsonSerializer.Serialize(new { type = "char", text, unmodifiedText = text }));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                    JsonSerializer.Serialize(new { type = "keyUp", key = text, code = "Key" + char.ToUpperInvariant(c) }));
            }

            async Task Prepare(string targetId, string? setup = null, string markup = "")
            {
                realmMarkup = markup;
                controller.Disarm();
                await SelfTestMode.NavigateAsync(core, origin + "/a1-key-blur");
                await Task.Delay(100);
                if (setup is not null) await core.ExecuteScriptAsync(setup);
                await core.ExecuteScriptAsync($"document.getElementById('{targetId}').focus()");
            }

            async Task<InteractionOutcome?> Capture(Func<Task> act, string? afterArm = null)
            {
                var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
                void Completed(InteractionOutcome outcome) => done.TrySetResult(outcome);
                controller.Completed += Completed;
                try
                {
                    log.Check(await controller.ArmAsync() == ArmState.Armed, "A1 KEY_BLUR controller armed");
                    capturedAuthority = controller.StreamingAuthority;
                    if (afterArm is not null) await core.ExecuteScriptAsync(afterArm);
                    await act();
                    await Task.WhenAny(done.Task, Task.Delay(2000));
                    var result = done.Task.IsCompletedSuccessfully ? done.Task.Result : null;
                    controller.Disarm();
                    return result;
                }
                finally { controller.Completed -= Completed; }
            }

            async Task Positive(string name, string targetId, string expectedTag, string expectedEventType, Func<Task> act, string? setup = null)
            {
                positives++;
                await Prepare(targetId, setup);
                var outcome = await Capture(act);
                var captured = outcome?.Status == InteractionOutcome.Captured && outcome.Tag == expectedTag && outcome.TraceId == SyntheticPage.TraceId;
                var authority = capturedAuthority;
                if (!captured)
                {
                    missed++;
                    var evts = await core.ExecuteScriptAsync("JSON.stringify(window.keyBlurEvents)");
                    var diag = authority is null ? "null" : await core.ExecuteScriptAsync(CaptureScript.Snapshot(authority));
                    log.Write($"[DIAG {name}] events={evts} diag={diag}");
                }
                log.Check(captured, "A1 KEY_BLUR positive " + name, outcome?.Reason ?? "NO_CAPTURE");
                var exact = authority?.BoundEventType == expectedEventType && outcome?.Execution?.RuntimeHandlerExecution == "CONFIRMED";
                if (!exact) missed++;
                log.Check(exact, "A1 KEY_BLUR exact authority " + name, authority?.Violation);
                var bodyPrefix = expectedEventType == "submit" ? "SUBMIT|" : expectedEventType == "blur" ? "KEY_BLUR|" : "KEY_CHANGE|";
                log.Check(authority?.Bodies.Count(b => b.StartsWith("BIND|", StringComparison.Ordinal)) == 1 &&
                          authority.Bodies.Count(b => b.StartsWith(bodyPrefix, StringComparison.Ordinal)) == 1,
                          "A1 KEY_BLUR single binding and proof " + name);
            }

            async Task Negative(string name, string targetId, Func<Task> act, string? setup = null, string? afterArm = null, Func<Task>? beforeArm = null, string markup = "")
            {
                negatives++;
                await Prepare(targetId, setup, markup);
                if (beforeArm is not null) await beforeArm();
                var outcome = await Capture(act, afterArm);
                if (capturedAuthority is { } authority)
                {
                    await core.ExecuteScriptAsync(CaptureScript.Seal(authority));
                    await Task.WhenAny(authority.Finished, Task.Delay(500));
                }
                var bad = outcome?.Tag == "form" || outcome?.Tag == "input" || outcome?.Tag == "textarea" ||
                    outcome?.Execution?.RuntimeHandlerExecution == "CONFIRMED" ||
                    capturedAuthority?.Evaluate().RuntimeHandlerExecution == "CONFIRMED" ||
                    capturedAuthority?.Bodies.Any(b => b.StartsWith("ROOT|", StringComparison.Ordinal) ||
                        b.StartsWith("BIND|", StringComparison.Ordinal) || b.StartsWith("SUBMIT|", StringComparison.Ordinal) ||
                        b.StartsWith("KEY_BLUR|", StringComparison.Ordinal) || b.StartsWith("KEY_CHANGE|", StringComparison.Ordinal)) == true;
                if (bad) wrong++;
                log.Check(!bad && (outcome is null || outcome.Status == InteractionOutcome.Stopped), "A1 KEY_BLUR negative " + name, outcome?.Status);
            }

            // --- POSITIVES ---
            await Positive("Enter implicit form submit", "sub-input", "form", "submit", async () =>
            {
                await SendCdpKey("Enter", 13);
            });

            await Positive("Tab blur on input", "blur-input", "input", "blur", async () =>
            {
                await SendCdpKey("Tab", 9);
            });

            await Positive("Tab blur on textarea", "blur-area", "textarea", "blur", async () =>
            {
                await SendCdpKey("Tab", 9);
            });

            await Positive("Input change via typing + Tab", "change-input", "input", "change", async () =>
            {
                await SendCdpChar('x');
                await Task.Delay(50);
                await SendCdpKey("Tab", 9);
            });

            await Positive("Input change via typing + Enter", "change-enter", "input", "change", async () =>
            {
                await SendCdpChar('y');
                await Task.Delay(50);
                await SendCdpKey("Enter", 13);
            });

            // --- NEGATIVES ---
            // 1. Synthetic events
            await Negative("synthetic submit", "sub-input", async () =>
            {
                await core.ExecuteScriptAsync("document.getElementById('sub-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
            });

            await Negative("synthetic blur", "blur-input", async () =>
            {
                await core.ExecuteScriptAsync("document.getElementById('blur-input').dispatchEvent(new Event('blur'))");
            });

            await Negative("synthetic change", "change-input", async () =>
            {
                await core.ExecuteScriptAsync("document.getElementById('change-input').dispatchEvent(new Event('change', { bubbles: true }))");
            });

            await Negative("synthetic Enter keydown + submit", "sub-input", async () =>
            {
                await core.ExecuteScriptAsync("document.getElementById('sub-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
                await core.ExecuteScriptAsync("document.getElementById('sub-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
            });

            await Negative("synthetic Tab keydown + blur", "blur-input", async () =>
            {
                await core.ExecuteScriptAsync("document.getElementById('blur-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))");
                await core.ExecuteScriptAsync("document.getElementById('blur-input').dispatchEvent(new Event('blur'))");
            });

            // 2. Programmatic methods
            await Negative("programmatic form.submit()", "sub-input", async () =>
            {
                await core.ExecuteScriptAsync("document.getElementById('sub-form').submit()");
            });

            await Negative("programmatic form.requestSubmit()", "sub-input", async () =>
            {
                await core.ExecuteScriptAsync("document.getElementById('sub-form').requestSubmit()");
            });

            await Negative("programmatic el.blur()", "blur-input", async () =>
            {
                await core.ExecuteScriptAsync("document.getElementById('blur-input').blur()");
            });

            await Negative("programmatic el.focus()", "blur-input", async () =>
            {
                await core.ExecuteScriptAsync("document.getElementById('next-input').focus()");
            });

            // 3. Script value write & restore [a, b, a]
            await Negative("script write before Enter submit", "sub-input", async () =>
            {
                await SendCdpKey("Enter", 13);
            }, afterArm: "document.getElementById('sub-input').value = 'script-written'");

            await Negative("script write and restore [a, b, a] before Enter submit", "sub-input", async () =>
            {
                await SendCdpKey("Enter", 13);
            }, afterArm: "const el = document.getElementById('sub-input'); el.value = 'temp'; el.value = 'submit-val';");

            await Negative("script write before Tab blur", "blur-input", async () =>
            {
                await SendCdpKey("Tab", 9);
            }, afterArm: "document.getElementById('blur-input').value = 'script-written'");

            await Negative("script write and restore [a, b, a] before Tab blur", "blur-input", async () =>
            {
                await SendCdpKey("Tab", 9);
            }, afterArm: "const el = document.getElementById('blur-input'); el.value = 'temp'; el.value = 'blur-val';");

            // 4. Propagation stop
            await Negative("keydown stopPropagation on Enter", "sub-input", async () =>
            {
                await SendCdpKey("Enter", 13);
            }, setup: "document.getElementById('sub-input').addEventListener('keydown', e => e.stopPropagation())");

            await Negative("keydown stopPropagation on Tab", "blur-input", async () =>
            {
                await SendCdpKey("Tab", 9);
            }, setup: "document.getElementById('blur-input').addEventListener('keydown', e => e.stopPropagation())");

            // 5. B1/B2 Realm cases
            await Negative("iframe presence about:blank", "sub-input", async () =>
            {
                await SendCdpKey("Enter", 13);
            }, markup: "<iframe src='about:blank'></iframe>");

            await Negative("srcdoc iframe presence", "blur-input", async () =>
            {
                await SendCdpKey("Tab", 9);
            }, markup: "<iframe srcdoc='<p>test</p>'></iframe>");

            await Negative("window.open call taints realm", "sub-input", async () =>
            {
                await SendCdpKey("Enter", 13);
            }, afterArm: "try { window.open('about:blank', '_blank'); } catch (_) {}");

            await Negative("document.domain setter taints realm", "blur-input", async () =>
            {
                await SendCdpKey("Tab", 9);
            }, afterArm: "try { document.domain = document.domain; } catch (_) {}");

            await Negative("Worker message invoking setter", "sub-input", async () =>
            {
                await Task.Delay(100);
                await SendCdpKey("Enter", 13);
            }, setup: """
                try {
                  const blob = new Blob(["onmessage = () => postMessage('run');"], { type: 'application/javascript' });
                  window.keyWorker = new Worker(URL.createObjectURL(blob));
                  window.keyWorker.onmessage = () => { document.getElementById('sub-input').value = 'worker-val'; };
                } catch (_) {}
                """, afterArm: "try { window.keyWorker.postMessage('go'); } catch (_) {}");

            await Negative("borrowed setter from removed frame", "blur-input", async () =>
            {
                await SendCdpKey("Tab", 9);
            }, setup: """
                const fr = document.createElement('iframe');
                document.body.appendChild(fr);
                window.borrowedSetter = Object.getOwnPropertyDescriptor(fr.contentWindow.HTMLInputElement.prototype, 'value').set;
                document.body.removeChild(fr);
                """, afterArm: "window.borrowedSetter.call(document.getElementById('blur-input'), 'borrowed');");
        }
        finally
        {
            trace.A8Route = previousRoute;
            log.Write($"A1_KEY_BLUR_RESULT positives={positives} negatives={negatives} wrong={wrong} missed={missed}");
            log.Check(wrong == 0, "A1 KEY_BLUR WRONG CONFIRMED == 0");
            log.Check(missed == 0, "A1 KEY_BLUR MISSED == 0");
        }
    }
}
