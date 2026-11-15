using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

internal static class SelectChangeSelfTest
{
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);

    private static string Resource(string name)
    {
        using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("TRACE_BROWSER.v127-a1-select." + name)!;
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd().Replace("\r\n", "\n", StringComparison.Ordinal);
    }

    public static async Task RunAsync(CoreWebView2 core, IntPtr hwnd, string origin, NextInteractionController controller,
        SyntheticTraceServer trace, TestLog log)
    {
        log.Section("[A1 SELECT] real WebView2 trusted selection and ambiguity");
        var previousRoute = trace.A8Route;
        var previousNetwork = controller.NetworkCausality;
        var network = new NetworkCausalityRegistry();
        var positives = 0;
        var negatives = 0;
        var wrong = 0;
        var missed = 0;
        var realmMarkup = "";
        ExecutionAuthority? capturedAuthority = null;
        trace.A8Route = path => path switch
        {
            "/a1-select" => LoopbackResponse.Html($$"""
                <!doctype html><html><body>
                <select id="primary" data-trace-id="{{SyntheticPage.TraceId}}" style="width:240px;height:40px">
                  <option>synthetic-first</option><option>synthetic-second</option><option>synthetic-third</option>
                </select>
                <select id="secondary" style="width:180px;height:40px"><option>first</option><option>second</option><option>third</option></select>
                <button id="other">other</button>{{realmMarkup}}<script src="/js/select.js"></script></body></html>
                """),
            "/js/select.js" => new LoopbackResponse(200, Resource("select.js"), "application/javascript"),
            "/api/selection" => LoopbackResponse.Json(200, "{}"),
            _ => previousRoute?.Invoke(path)
        };
        try
        {
            using var document = JsonDocument.Parse(Resource("select-network.json"));
            var snapshot = document.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString();
            var set = NetworkCausalitySet.Parse(document.RootElement, snapshot);
            log.Check(set.IsReady && set.Callsites.Count == 1, "A1 SELECT exact fixture A6 receipt");
            controller.NetworkCausality = network;
            log.Check(await network.RegisterAsync(core, set) == "READY", "A1 SELECT A6 breakpoints installed");

            async Task Prepare(string? setup = null, string markup = "")
            {
                realmMarkup = markup;
                controller.Disarm();
                await SelfTestMode.NavigateAsync(core, origin + "/a1-select");
                await Task.Delay(120);
                if (setup is not null) await core.ExecuteScriptAsync(setup);
                await core.ExecuteScriptAsync("document.getElementById('primary').focus()");
            }
            async Task<InteractionOutcome?> Capture(Func<Task> act, string? afterArm = null, bool navigation = false)
            {
                var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
                void Completed(InteractionOutcome outcome) => done.TrySetResult(outcome);
                controller.Completed += Completed;
                try
                {
                    log.Check(await controller.ArmAsync() == ArmState.Armed, "A1 SELECT production controller armed");
                    capturedAuthority = controller.StreamingAuthority;
                    if (afterArm is not null) await core.ExecuteScriptAsync(afterArm);
                    await act();
                    await Task.WhenAny(done.Task, Task.Delay(navigation ? 12000 : 1500));
                    var result = done.Task.IsCompletedSuccessfully ? done.Task.Result : null;
                    controller.Disarm();
                    return result;
                }
                finally { controller.Completed -= Completed; }
            }
            async Task Positive(string name, Func<Task> act, string? setup = null, bool navigation = false)
            {
                positives++;
                await Prepare(setup);
                var outcome = await Capture(act, navigation: navigation);
                var captured = outcome?.Status == InteractionOutcome.Captured && outcome.Tag == "select" && outcome.TraceId == SyntheticPage.TraceId;
                if (!captured) missed++;
                log.Check(captured, "A1 SELECT positive " + name, outcome?.Reason ?? "NO_CAPTURE");
                if (!navigation)
                {
                    var authority = capturedAuthority;
                    using var oracle = JsonDocument.Parse(await core.ExecuteScriptAsync("JSON.stringify(window.selectExpected)"));
                    using var ids = JsonDocument.Parse(oracle.RootElement.GetString()!);
                    var expected = ids.RootElement.EnumerateArray().Select(item => item.GetInt32()).Order().ToArray();
                    if (outcome?.Execution?.RuntimeHandlerExecution == "CONFIRMED" && !outcome.Execution.LinkedRegistrations.Order().SequenceEqual(expected)) wrong++;
                    var exact = authority?.BoundEventType == "change" && outcome?.Execution?.RuntimeHandlerExecution == "CONFIRMED" &&
                        outcome.Execution.LinkedRegistrations.Order().SequenceEqual(expected) && outcome.NetworkCausality is { State: "CONFIRMED", Operations.Count: 1 };
                    if (!exact) missed++;
                    if (!captured || !exact)
                    {
                        log.Write("A1_SELECT_EVENTS=" + await core.ExecuteScriptAsync("JSON.stringify(window.selectEvents)"));
                        log.Write("A1_SELECT_STATE=" + await core.ExecuteScriptAsync("document.getElementById('primary').selectedIndex"));
                        if (authority is not null) log.Write("A1_SELECT_DIAG=" + await core.ExecuteScriptAsync(CaptureScript.Snapshot(authority)));
                    }
                    log.Check(exact, "A1 SELECT A2/A6 exact change " + name, outcome?.NetworkCausality?.Reason ?? authority?.Violation);
                    log.Check(authority?.Bodies.Count(body => body.StartsWith("BIND|", StringComparison.Ordinal)) == 1 &&
                        authority.Bodies.Count(body => body.StartsWith("SELECT|", StringComparison.Ordinal)) == 1,
                        "A1 SELECT one action one binding " + name);
                }
                else
                {
                    await Task.Delay(180);
                    log.Check(core.Source.Contains("arrived", StringComparison.Ordinal), "A1 SELECT onchange navigation occurred");
                    log.Check(outcome?.Execution?.ApplicationHandler != "CONFIRMED", "A1 SELECT property navigation remains unverified in A2");
                }
            }
            async Task Negative(string name, Func<Task> act, string? setup = null, string? afterArm = null, string? oracle = null, Func<Task>? beforeArm = null, string markup = "")
            {
                negatives++;
                await Prepare(setup, markup);
                if (beforeArm is not null) await beforeArm();
                var outcome = await Capture(act, afterArm);
                if (capturedAuthority is { } authority)
                {
                    await core.ExecuteScriptAsync(CaptureScript.Seal(authority));
                    await Task.WhenAny(authority.Finished, Task.Delay(500));
                }
                var bad = outcome?.Tag == "select" || outcome?.Execution?.RuntimeHandlerExecution == "CONFIRMED" ||
                    capturedAuthority?.Evaluate().RuntimeHandlerExecution == "CONFIRMED" ||
                    capturedAuthority?.Bodies.Any(body => body.StartsWith("ROOT|", StringComparison.Ordinal) ||
                        body.StartsWith("BIND|", StringComparison.Ordinal) || body.StartsWith("SELECT|", StringComparison.Ordinal)) == true;
                if (bad) wrong++;
                log.Check(!bad && (outcome is null || outcome.Status == InteractionOutcome.Stopped), "A1 SELECT negative " + name, outcome?.Status);
                if (bad || outcome is not null && outcome.Status != InteractionOutcome.Stopped)
                    log.Write($"A1_SELECT_NEGATIVE_DIAGNOSTIC name={name} status={outcome?.Status} tag={outcome?.Tag} reason={outcome?.Reason} " +
                        $"runtime={capturedAuthority?.Evaluate().RuntimeHandlerExecution} roots={capturedAuthority?.Bodies.Count(body => body.StartsWith("ROOT|", StringComparison.Ordinal))} " +
                        $"binds={capturedAuthority?.Bodies.Count(body => body.StartsWith("BIND|", StringComparison.Ordinal))} selects={capturedAuthority?.Bodies.Count(body => body.StartsWith("SELECT|", StringComparison.Ordinal))}");
                if (oracle is not null)
                    log.Check(await core.ExecuteScriptAsync("Boolean(" + oracle + ")") == "true", "A1 SELECT native oracle " + name);
            }
            async Task Key(string key, int code)
            {
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", JsonSerializer.Serialize(new { type = "keyDown", key, code = key, windowsVirtualKeyCode = code }));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", JsonSerializer.Serialize(new { type = "keyUp", key, code = key, windowsVirtualKeyCode = code }));
            }
            async Task NativeKey(byte key)
            {
                if (GetForegroundWindow() != hwnd)
                {
                    log.Check(false, "A1 SELECT OS key refused outside owned foreground");
                    return;
                }
                keybd_event(key, 0, 0, UIntPtr.Zero);
                keybd_event(key, 0, 2, UIntPtr.Zero);
                await Task.Delay(100);
            }
            async Task Popup(byte? opener = null)
            {
                SetForegroundWindow(hwnd);
                for (var i = 0; i < 20 && GetForegroundWindow() != hwnd; i++) await Task.Delay(50);
                var foreground = GetForegroundWindow() == hwnd;
                log.Check(foreground, "A1 SELECT native popup host has foreground");
                if (!foreground) return;
                if (opener is { } key) await NativeKey(key);
                else await TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('primary')");
                log.Check(controller.IsArmed, "A1 SELECT opening native dropdown keeps arm");
                // CDP mouseReleased can return before the browser's native menu
                // accepts OS keyboard input. Wait for the browser's own open state;
                // absence of input/change is a harness miss, never select evidence.
                var opened = false;
                for (var i = 0; i < 40 && !opened; i++)
                {
                    opened = await core.ExecuteScriptAsync("document.getElementById('primary').matches(':open')") == "true";
                    if (!opened) await Task.Delay(50);
                }
                log.Check(opened, "A1 SELECT native popup is open before OS selection keys");
                if (!opened) return;
                await NativeKey(0x28);
                await NativeKey(0x0D);
                log.Check(await core.ExecuteScriptAsync("!document.getElementById('primary').matches(':open')") == "true",
                    "A1 SELECT native popup closes after OS selection keys");
            }
            await Positive("ArrowDown", () => Key("ArrowDown", 40));
            await Positive("ArrowUp", () => Key("ArrowUp", 38), "document.getElementById('primary').selectedIndex=2");
            await Positive("Home", () => Key("Home", 36), "document.getElementById('primary').selectedIndex=2");
            await Positive("End", () => Key("End", 35));
            await Positive("native listbox option", () => TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('primary').options[1]"),
                "document.getElementById('primary').size=3");
            await Positive("native mouse dropdown", () => Popup());
            await Positive("Space native dropdown", () => Popup(0x20));
            await Positive("Enter native dropdown", () => Popup(0x0D));
            await Positive("top select with nested shadow and no foreign realm", () => Key("ArrowDown", 40),
                "const h=document.createElement('div');document.body.append(h);const sh=h.attachShadow({mode:'closed'});" +
                "const nested=document.createElement('div');sh.append(nested);nested.attachShadow({mode:'open'})");
            await Positive("onchange navigation", () => Key("ArrowDown", 40), "document.getElementById('primary').setAttribute('onchange',\"location.href='/a1-select?arrived=1'\")", navigation: true);

            await Negative("synthetic change", async () => { await core.ExecuteScriptAsync("document.getElementById('primary').dispatchEvent(new Event('change',{bubbles:true}))"); });
            await Negative("script index then trusted key", () => Key("ArrowDown", 40), afterArm: "document.getElementById('primary').selectedIndex=1");
            await Negative("script value then trusted key", () => Key("ArrowDown", 40), afterArm: "document.getElementById('primary').value='synthetic-second'");
            await Negative("script option then trusted key", () => Key("ArrowDown", 40), afterArm: "document.getElementById('primary').options[1].selected=true");
            await Negative("script write restored before trusted key", () => Key("ArrowDown", 40), afterArm: "const s=document.getElementById('primary');s.selectedIndex=1;s.selectedIndex=0");
            await Negative("input handler script write", () => Key("ArrowDown", 40), setup: "document.getElementById('primary').addEventListener('input',()=>document.getElementById('primary').selectedIndex=2)");
            await Negative("keydown handler script write", () => Key("ArrowDown", 40), setup: "document.getElementById('primary').addEventListener('keydown',()=>document.getElementById('primary').selectedIndex=1)");
            await Negative("script attribute mutation", () => Key("ArrowDown", 40), afterArm: "document.getElementById('primary').options[1].setAttribute('selected','')");
            await Negative("missing precursor propagation", () => Key("ArrowDown", 40), setup: "document.getElementById('primary').addEventListener('keydown',e=>e.stopPropagation())");
            await Negative("two selects", async () => {
                await Key("Enter", 13); await NativeKey(0x1B);
                await core.ExecuteScriptAsync("document.getElementById('secondary').focus()");
                await Key("ArrowDown", 40);
            });
            await Negative("iframe interaction", async () => {
                await core.ExecuteScriptAsync("document.querySelector('iframe').contentDocument.querySelector('select').focus()");
                await Key("ArrowDown", 40);
            }, setup: "const f=document.createElement('iframe');f.srcdoc='<select><option>one</option><option>two</option></select>';document.body.appendChild(f)");
            await Negative("borrowed frame setter", () => Key("ArrowDown", 40), setup: "const f=document.createElement('iframe');document.body.appendChild(f)",
                afterArm: "Object.getOwnPropertyDescriptor(document.querySelector('iframe').contentWindow.HTMLSelectElement.prototype,'selectedIndex').set.call(document.getElementById('primary'),1)");
            await Negative("removed frame setter realm", () => Key("ArrowDown", 40),
                setup: "const f=document.createElement('iframe');document.body.appendChild(f);window.borrowedSelection=Object.getOwnPropertyDescriptor(f.contentWindow.HTMLSelectElement.prototype,'selectedIndex').set;f.remove()",
                afterArm: "window.borrowedSelection.call(document.getElementById('primary'),1)");
            await Negative("click then script then native selection", async () => {
                SetForegroundWindow(hwnd);
                await TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('primary')");
                await core.ExecuteScriptAsync("document.getElementById('primary').selectedIndex=1");
                await NativeKey(0x28); await NativeKey(0x0D);
            });
            await Negative("form reset", () => Key("ArrowDown", 40), setup: "const form=document.createElement('form');document.body.appendChild(form);form.appendChild(document.getElementById('primary'))",
                afterArm: "document.querySelector('form').reset()");

            // B1's four independent repros, with native selection history checked
            // separately from the sealed host's refusal. No option values escape.
            const string hidden = "const s=document.getElementById('primary');const h=document.createElement('div');document.body.append(h);" +
                "window.sh=h.attachShadow({mode:'open'});const f=document.createElement('iframe');sh.append(f);" +
                "window.borrow=Object.getOwnPropertyDescriptor(f.contentWindow.HTMLSelectElement.prototype,'selectedIndex').set;" +
                "window.borrowDiff=borrow!==Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'selectedIndex').set;";
            const string restore = "s.addEventListener('input',()=>{window.nativeStates=[s.selectedIndex];borrow.call(s,2);nativeStates.push(s.selectedIndex);" +
                "borrow.call(s,1);nativeStates.push(s.selectedIndex)})";
            await Negative("N39 shadow frame presence", () => Key("ArrowDown", 40), setup: hidden,
                oracle: "borrowDiff && sh.querySelectorAll('iframe').length===1");
            await Negative("N40 shadow input write restore", () => Key("ArrowDown", 40), setup: hidden + restore,
                oracle: "borrowDiff && nativeStates.join(',')==='1,2,1'");
            await Negative("N41 removed shadow realm write restore", () => Key("ArrowDown", 40), setup: hidden + "f.remove();" + restore,
                oracle: "borrowDiff && sh.querySelectorAll('iframe').length===0 && nativeStates.join(',')==='1,2,1'");
            await Negative("N42 shadow window change write", () => Key("ArrowDown", 40),
                setup: hidden + "window.addEventListener('change',()=>{window.nativeStates=[s.selectedIndex];borrow.call(s,2);nativeStates.push(s.selectedIndex)},true)",
                oracle: "borrowDiff && nativeStates.join(',')==='1,2'");
            await Negative("closed shadow frame restore", () => Key("ArrowDown", 40),
                setup: hidden.Replace("mode:'open'", "mode:'closed'", StringComparison.Ordinal) + restore,
                oracle: "nativeStates.join(',')==='1,2,1'");
            await Negative("removed closed shadow frame restore", () => Key("ArrowDown", 40),
                setup: hidden.Replace("mode:'open'", "mode:'closed'", StringComparison.Ordinal) + "f.remove();" + restore,
                oracle: "sh.querySelectorAll('iframe').length===0 && nativeStates.join(',')==='1,2,1'");
            await Negative("foreign value setter restore", () => Key("ArrowDown", 40), setup: hidden +
                "const setValue=Object.getOwnPropertyDescriptor(f.contentWindow.HTMLSelectElement.prototype,'value').set;" +
                "s.addEventListener('input',()=>{window.nativeStates=[s.selectedIndex];setValue.call(s,'synthetic-third');nativeStates.push(s.selectedIndex);" +
                "setValue.call(s,'synthetic-second');nativeStates.push(s.selectedIndex)})",
                oracle: "nativeStates.join(',')==='1,2,1'");

            // These presence-only cases deliberately never access contentWindow:
            // the full tree/history observer itself must exclude the realm.
            const string unborrowed = "const h=document.createElement('div');document.body.append(h);window.sh=h.attachShadow({mode:'open'});" +
                "const f=document.createElement('iframe');sh.append(f);";
            await Negative("unborrowed open shadow frame", () => Key("ArrowDown", 40), setup: unborrowed,
                oracle: "sh.querySelectorAll('iframe').length===1");
            await Negative("unborrowed removed closed shadow frame", () => Key("ArrowDown", 40),
                setup: unborrowed.Replace("mode:'open'", "mode:'closed'", StringComparison.Ordinal) + "f.remove();",
                oracle: "sh.querySelectorAll('iframe').length===0");
            await Negative("nested shadow frame history", () => Key("ArrowDown", 40), setup:
                "const h=document.createElement('div');document.body.append(h);const outer=h.attachShadow({mode:'closed'});" +
                "const nested=document.createElement('div');outer.append(nested);window.sh=nested.attachShadow({mode:'closed'});" +
                "const f=document.createElement('iframe');sh.append(f);f.remove();",
                oracle: "sh.querySelectorAll('iframe').length===0");
            await Negative("shadow frame inserted removed during arm", () => Key("ArrowDown", 40),
                setup: "const h=document.createElement('div');document.body.append(h);window.sh=h.attachShadow({mode:'closed'})",
                afterArm: "const f=document.createElement('iframe');sh.append(f);f.remove()",
                oracle: "sh.querySelectorAll('iframe').length===0");
            await Negative("removed shadow host preserves realm history", () => Key("ArrowDown", 40), setup: unborrowed + "window.hiddenHost=h;h.remove();f.remove();",
                oracle: "!hiddenHost.isConnected && sh.querySelectorAll('iframe').length===0");
            await Negative("about blank iframe realm", () => Key("ArrowDown", 40), setup: unborrowed.Replace("sh.append(f);", "f.src='about:blank';sh.append(f);", StringComparison.Ordinal),
                oracle: "sh.querySelector('iframe').getAttribute('src')==='about:blank'");
            await Negative("srcdoc shadow iframe realm", () => Key("ArrowDown", 40),
                setup: unborrowed.Replace("sh.append(f);", "f.srcdoc='<select><option>one</option><option>two</option></select>';sh.append(f);", StringComparison.Ordinal),
                oracle: "sh.querySelector('iframe').hasAttribute('srcdoc')");
            await Negative("declarative closed shadow frame", () => Key("ArrowDown", 40),
                setup: "const h=document.createElement('div');document.body.append(h);h.setHTMLUnsafe('<template shadowrootmode=closed><iframe></iframe></template>');window.declarativeCreated=true",
                oracle: "window.declarativeCreated===true");
            await Negative("parser closed shadow frame", () => Key("ArrowDown", 40),
                markup: "<div><template shadowrootmode='closed'><iframe></iframe></template></div>", beforeArm: async () =>
                {
                    using var frameTree = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}"));
                    log.Check(frameTree.RootElement.GetProperty("frameTree").GetProperty("childFrames").GetArrayLength() == 1,
                        "A1 SELECT native parser closed frame present");
                });
            await Negative("removed parser closed frame history", () => Key("ArrowDown", 40),
                markup: "<div><template shadowrootmode='closed'><iframe srcdoc=\"<script>parent.nativeFrameRemoved=true;frameElement.remove()</script>\"></iframe></template></div>",
                oracle: "window.nativeFrameRemoved===true", beforeArm: async () =>
                {
                    await Task.Delay(200);
                    using var frameTree = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}"));
                    var root = frameTree.RootElement.GetProperty("frameTree");
                    log.Check(!root.TryGetProperty("childFrames", out var children) || children.GetArrayLength() == 0,
                        "A1 SELECT native parser frame removed before arm");
                });
            await Negative("document domain relaxation attempt", () => Key("ArrowDown", 40),
                setup: "window.domainAttempted=true;try{document.domain=document.domain}catch{}", oracle: "domainAttempted");
            var realmPopups = new List<Ui.PopupWindow>();
            void OnRealmPopup(Ui.PopupWindow popup) => realmPopups.Add(popup);
            Ui.PopupHost.Opened += OnRealmPopup;
            try
            {
                await Negative("removed window open realm setter restore", () => Key("ArrowDown", 40),
                    setup: "window.popupRealm=window.open('about:blank')", beforeArm: async () =>
                    {
                        var ready = false;
                        for (var i = 0; i < 30 && !ready; i++)
                        {
                            await Task.Delay(100);
                            ready = await core.ExecuteScriptAsync("Boolean(window.popupRealm && typeof popupRealm.HTMLSelectElement==='function')") == "true";
                        }
                        log.Check(ready && realmPopups.Count == 1, "A1 SELECT real same-origin popup realm ready");
                        await core.ExecuteScriptAsync("if(window.popupRealm && typeof popupRealm.HTMLSelectElement==='function'){" +
                            "const s=document.getElementById('primary');const borrow=Object.getOwnPropertyDescriptor(popupRealm.HTMLSelectElement.prototype,'selectedIndex').set;" +
                            "window.popupBorrowDiff=borrow!==Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'selectedIndex').set;popupRealm.close();" + restore + "}");
                        await core.ExecuteScriptAsync("document.getElementById('primary').focus()");
                    }, oracle: "window.popupBorrowDiff && nativeStates.join(',')==='1,2,1'");
            }
            finally
            {
                Ui.PopupHost.Opened -= OnRealmPopup;
                foreach (var popup in realmPopups) popup.Close();
            }
            await Negative("Worker message script writes", async () => { await Task.Delay(200); await Key("ArrowDown", 40); },
                setup: "const s=document.getElementById('primary');const url=URL.createObjectURL(new Blob(['onmessage=()=>postMessage(typeof HTMLSelectElement)'],{type:'text/javascript'}));" +
                "window.selectWorker=new Worker(url);URL.revokeObjectURL(url);selectWorker.onmessage=e=>{window.workerHasNoDom=e.data==='undefined';" +
                "window.nativeStates=[s.selectedIndex];s.selectedIndex=2;nativeStates.push(s.selectedIndex);s.selectedIndex=0;nativeStates.push(s.selectedIndex);selectWorker.terminate()}",
                afterArm: "selectWorker.postMessage('write')", oracle: "workerHasNoDom && nativeStates.join(',')==='0,2,0'");
            await Positive("clean document resets prior realm history", () => Key("ArrowDown", 40));

            log.Check(wrong == 0 && missed == 0, "A1 SELECT WRONG CONFIRMED and MISSED zero");
            log.Write($"A1_SELECT_POSITIVE={positives}");
            log.Write($"A1_SELECT_NEGATIVE={negatives}");
            log.Write($"A1_SELECT_WRONG_CONFIRMED={wrong}");
            log.Write($"A1_SELECT_EXPECTED_MISSED={missed}");
        }
        finally
        {
            controller.Disarm();
            await network.ClearAsync("A1_SELECT_TEST_COMPLETE");
            controller.NetworkCausality = previousNetwork;
            trace.A8Route = previousRoute;
        }
    }
}
