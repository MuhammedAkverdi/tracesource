using System.Windows;
using System.Text.Json;
using System.Security.Cryptography;
using System.Text;
using System.Net.Http;
using Microsoft.Web.WebView2.Wpf;
using Trace.Browser;
using Trace.Browser.Trace;

internal static class Program
{
    const string Source = "document.getElementById('run').addEventListener('click', function directRoot() {\n  fetch('/loaded/sync').then(r=>r.text()).then(()=>window.done++);\n});";
    static int pass, fail, claims;
    static string mode = "fetch";
    static void Check(bool valid, string code) { if (valid) pass++; else { fail++; Console.WriteLine("FAIL=" + code); } }
    static string Sha(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();
    [STAThread] static int Main()
    {
        using var input = JsonDocument.Parse(Console.ReadLine()!);
        int service = input.RootElement.GetProperty("service").GetInt32(), port = input.RootElement.GetProperty("port").GetInt32();
        string token = input.RootElement.GetProperty("token").GetString()!;
        mode = input.RootElement.GetProperty("mode").GetString()!;
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var view = new WebView2();
        var window = new Window { Content = view, Width = 600, Height = 400, ShowInTaskbar = false,
            WindowStyle = WindowStyle.None, Left = -32000, Top = -32000 };
        window.Loaded += async (_, _) => {
            try { await Run(view, service, port, token); }
            catch (Exception e) { fail++; Console.WriteLine("FAIL=" + (System.Text.RegularExpressions.Regex.IsMatch(e.Message, "^[A-Z0-9_]+$") ? e.Message : "PRODUCT_EXCEPTION_" + e.GetType().Name)); }
            finally { view.Dispose(); window.Close(); app.Shutdown(); }
        };
        app.Run(window);
        Console.WriteLine(JsonSerializer.Serialize(new { passed = pass, failed = fail, confirmedClaims = claims,
            wrongConfirmed = fail == 0 ? 0 : (int?)null }));
        return fail == 0 && (mode == "form" || mode == "missing-nav" ? claims == 0 : claims > 0) ? 0 : 1;
    }
    static NetworkCausalitySet SourceSet()
    {
        var hash = Sha(Source); var snapshot = Sha("s2-product-synthetic-snapshot");
        var set = new { grammarVersion = "trace.a6.direct-fetch-grammar/1", analyzerVersion = "trace.a6.fetch-callsite-analyzer/1", snapshotSha256 = snapshot,
            files = new[] { new { repoId = "synthetic", file = "rw-product.js", fileSha256 = hash, servedSha256 = hash, urlPath = "rw-product.js", flags = Array.Empty<string>() } },
            callsites = new[] { new { callsiteId = Sha("s2-product-callsite"), repoId = "synthetic", file = "rw-product.js", fileSha256 = hash,
                support = "SUPPORTED", detail = (string?)null, method = "GET", path = "/loaded/sync", api = "FETCH", breakAt = new { line = 2, column = 2 } } } };
        var raw = JsonSerializer.Serialize(set);
        using var json = JsonDocument.Parse("{\"schemaVersion\":\"trace.pilot.network-causality/1\",\"state\":\"READY\",\"setSha256\":\"" + Sha(raw) + "\",\"set\":" + raw + "}");
        return NetworkCausalitySet.Parse(json.RootElement, snapshot);
    }
    static async Task Run(WebView2 view, int service, int port, string token)
    {
        using var client = new TraceServerClient(new Uri("http://127.0.0.1:" + service)); client.Unlock(token);
        using var profile = SessionProfile.CreateEphemeral();
        using var target = await RuntimeWitnessOwnedBrowserTarget.CreateAsync(profile);
        await view.EnsureCoreWebView2Async(target.EnvironmentInstance); var core = view.CoreWebView2;
        Check(await target.BindAsync(core), "ACTUAL_OWNED_TARGET");
        Check(await EventRegistrationController.InstallAsync(core), "ACTUAL_DOCUMENT_START_CLOSURE");
        var registry = new NetworkCausalityRegistry(); var verifier = new BrowserCdpVerifier();
        var navigation = new NavigationCdpVerifier(); Check(await navigation.AttachAsync(core), "ACTUAL_NAV_A7_ATTACH");
        Check(await verifier.AttachAsync(core), "ACTUAL_A7_ATTACH");
        Check(await registry.RegisterAsync(core, SourceSet()) == "READY", "ACTUAL_A6_SOURCE_SET");
        var loaded = new TaskCompletionSource(); core.NavigationCompleted += (_, e) => loaded.TrySetResult();
        core.Navigate("http://127.0.0.1:" + port + "/rw-product" + (mode == "fetch" ? "" : mode == "form" ? "-form" : "-link")); await loaded.Task.WaitAsync(TimeSpan.FromSeconds(15));
        var launch = await client.GetRuntimeWitnessBrowserLaunchAsync(); Check(launch != null, "AUTHENTICATED_REGISTER_OS_HTTP_PEER");
        if (launch == null) return;
        int responseStatus = 0, loadingFinished = 0;
        core.GetDevToolsProtocolEventReceiver("Network.responseReceived").DevToolsProtocolEventReceived += (_, e) => {
            using var json = JsonDocument.Parse(e.ParameterObjectAsJson);
            if (json.RootElement.GetProperty("type").GetString() == "Fetch")
                responseStatus = json.RootElement.GetProperty("response").GetProperty("status").GetInt32();
        };
        core.GetDevToolsProtocolEventReceiver("Network.loadingFinished").DevToolsProtocolEventReceived += (_, _) => loadingFinished++;
        using (var admission = RuntimeWitnessProductIngress.Open(launch)) Check(admission.Read(), "ACTUAL_S1_S2_OS_INGRESS");
        await using var bridge = await RuntimeWitnessBrowserBridge.OpenProductAsync(core, launch, new Uri("http://127.0.0.1:" + port), target);
        using var interaction = new NextInteractionController(core) { NetworkCausality = registry, BrowserCdp = verifier, RuntimeWitnessBrowser = bridge, NavigationCdp = navigation };
        var done = new TaskCompletionSource<InteractionOutcome>(); interaction.Completed += value => done.TrySetResult(value);
        Check(await interaction.ArmAsync(eventType: mode == "form" ? "submit" : "click", navKind: mode == "fetch" || mode == "missing-nav" ? null : mode == "form" ? "FORM_NATIVE" : "LINK_NAV") == ArmState.Armed, "ACTUAL_PRODUCT_ARM");
        Check(bridge.LastRootArmCode == "RW_S2_ROOT_ARM_OPEN", "ACTUAL_PRODUCT_ROOT_COLLECTOR_ARM");
        var documentCommitted = new TaskCompletionSource<bool>();
        core.NavigationCompleted += (_, e) => documentCommitted.TrySetResult(e.IsSuccess);
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", "{\"type\":\"mousePressed\",\"x\":50,\"y\":30,\"button\":\"left\",\"clickCount\":1}");
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", "{\"type\":\"mouseReleased\",\"x\":50,\"y\":30,\"button\":\"left\",\"clickCount\":1}");
        var outcome = await done.Task.WaitAsync(TimeSpan.FromSeconds(15));
        if (mode != "form") Check(outcome.Execution?.RootTrusted == true, "ACTUAL_SEALED_TRUSTED_ROOT");
        if (mode == "fetch") {
            if (outcome.NetworkCausality?.State != "CONFIRMED") Console.WriteLine("NETWORK_REASON=" + outcome.NetworkCausality?.Reason);
            Check(outcome.NetworkCausality?.State == "CONFIRMED", "ACTUAL_ROOT_A6_COMPLETE");
        }
        if (mode == "link") Check(outcome.NavigationCausality?.State == "CONFIRMED" && outcome.NavigationCdp?.State == "VERIFIED", "ACTUAL_DOCUMENT_NAV_BOUND");
        if (mode == "form" || mode == "missing-nav") {
            Check(await bridge.ReadControllerAsync(interaction.LastAuthority!, client.GetRuntimeWitnessBrowserLaunchAsync) == null,
                mode == "form" ? "UNVERIFIED_NATIVE_FORM_NO_CONTROLLER" : "MISSING_NAV_NO_CONTROLLER");
            if (mode == "form") {
                Check(outcome.NavigationCausality?.State != "CONFIRMED" && outcome.NavigationCdp?.State != "VERIFIED",
                    "NATIVE_FORM_ORACLE_UNVERIFIED");
                Check(await documentCommitted.Task.WaitAsync(TimeSpan.FromSeconds(15)), "ACTUAL_FORM_POST_DOCUMENT_COMMITTED");
                using var formHttp = new HttpClient(new SocketsHttpHandler { UseProxy = false });
                using var formOracle = JsonDocument.Parse(await formHttp.GetStringAsync("http://127.0.0.1:" + port + "/rw-product-oracle"));
                Check(formOracle.RootElement.GetProperty("receiving").GetUInt64() > 0, "FORM_POST_METHOD_EXECUTED_WITHOUT_CONTROLLER_CLAIM");
            }
            return;
        }
        var authority = interaction.LastAuthority!;
        RuntimeWitnessBrowserBridge.ProductControllerRead? decision = null;
        // Wait for an independent server completion fence, not for a timer to
        // certify it. Each attempt repeats all admission producers.
        for (int i = 0; i < 30 && decision == null; i++) { decision = await bridge.ReadControllerAsync(authority, client.GetRuntimeWitnessBrowserLaunchAsync); if (decision == null) await Task.Delay(50); }
        if (decision == null) {
            Console.WriteLine("FAIL=" + bridge.LastProductCode);
            Console.WriteLine("PRODUCT_BROWSER_RESPONSE_STATUS=" + responseStatus + " LOADING_FINISHED=" + loadingFinished);
        }
        Check(decision?.State == "CONFIRMED" && decision.Code == "RW_S2_CONTROLLER_WEB_PRODUCT", "FIRST_PRODUCT_CONTROLLER_WEB");
        Check(decision is {Controller:"LoadedController",Action:"Sync",HttpMethod:"GET"}, "PRODUCT_METADATA_NATIVE_METHOD_CARD_IDENTITY");
        using var http = new HttpClient(new SocketsHttpHandler { UseProxy = false });
        using var oracle = JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:" + port + "/rw-product-oracle"));
        Check(oracle.RootElement.GetProperty("receiving").GetUInt64() > 0, "INDEPENDENT_RECEIVING_REQUEST_EXECUTED");
        if (decision == null) Console.WriteLine("PRODUCT_NATIVE_RETIRE_STATE=" + oracle.RootElement.GetProperty("retirement").GetProperty("state").GetInt32() +
            " OUTCOME=" + oracle.RootElement.GetProperty("retirement").GetProperty("outcome").GetUInt32() + " FAULT_FLAGS=" + oracle.RootElement.GetProperty("faultFlags").GetUInt32());
        Check(oracle.RootElement.GetProperty("retirement").GetProperty("state").GetInt32() == 2 &&
            oracle.RootElement.GetProperty("retirement").GetProperty("outcome").GetUInt32() == 0, "PRODUCT_NATIVE_COMPLETED_WITHOUT_ABORT_ORACLE");
        using var serverState = JsonDocument.Parse(await http.GetStringAsync("http://127.0.0.1:" + port + "/loaded-stats"));
        if (decision == null) Console.WriteLine("PRODUCT_SERVER_BOUND_SUBJECTS=" + serverState.RootElement.GetProperty("application").GetProperty("boundSubjects").GetInt32());
        Check(decision != null && decision.Mvid == oracle.RootElement.GetProperty("mvid").GetGuid() &&
            decision.Token == oracle.RootElement.GetProperty("token").GetInt32() &&
            decision.ReceivingRequest == oracle.RootElement.GetProperty("receiving").GetUInt64(), "INDEPENDENT_PHYSICAL_METHOD_REQUEST_ORACLE");
        if (decision?.State == "CONFIRMED" && fail == 0) claims++;
        Check(await bridge.ReadControllerAsync(authority, () => Task.FromResult<RuntimeWitnessBrowserLaunch?>(null)) == null, "MISSING_LAUNCH_NO_CONFIRMATION");
        Check(await bridge.ReadControllerAsync(authority, () => Task.FromResult<RuntimeWitnessBrowserLaunch?>(launch with { Process = Guid.NewGuid() })) == null,
            "CROSS_PROCESS_LAUNCH_NO_CONFIRMATION");
        Check(await bridge.ReadControllerAsync(authority, client.GetRuntimeWitnessBrowserLaunchAsync) != null, "NEGATIVES_PRESERVE_PRODUCT_POSITIVE");
        if (mode == "link") {
            var changed = new TaskCompletionSource<bool>();
            core.NavigationCompleted += (_, e) => changed.TrySetResult(e.IsSuccess);
            core.Navigate("http://127.0.0.1:" + port + "/rw-product-link");
            Check(await changed.Task.WaitAsync(TimeSpan.FromSeconds(15)), "SECOND_DOCUMENT_COMMITTED");
            Check(await bridge.ReadControllerAsync(authority, client.GetRuntimeWitnessBrowserLaunchAsync) == null,
                "CHANGED_DOCUMENT_NO_RETAINED_NAV_CONTROLLER");
        }
        target.Dispose();
        Check(await bridge.ReadControllerAsync(authority, client.GetRuntimeWitnessBrowserLaunchAsync) == null, "G1_REVOKED_NO_CONFIRMATION");
    }
}
