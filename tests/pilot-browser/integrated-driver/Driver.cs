using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Ui;

// Test driver of the ACTUAL product window, assembly and routed UI actions.
// Reflection reads internal outcomes; it never fabricates an authority or stream.
internal static class Driver
{
    private const BindingFlags Private = BindingFlags.Instance | BindingFlags.NonPublic;
    private static readonly List<JsonElement> Outcomes = [];
    private static int HistoryRequests;
    private static string Stage = "LOAD";
    private static string? NavigationError;

    [STAThread]
    public static int Main(string[] args)
    {
        if (args.Length != 1) return 2;
        var config = JsonDocument.Parse(File.ReadAllText(args[0])).RootElement;
        var reportPath = config.GetProperty("report").GetString()!;
        var token = Console.ReadLine() ?? throw new InvalidOperationException("TEST_SESSION_TOKEN_MISSING");
        var origin = config.GetProperty("origin").GetString()!;
        var traceId = config.GetProperty("traceId").GetString()!;
        var profilePath = config.GetProperty("profile").GetString()!;
        Directory.CreateDirectory(profilePath);
        var assembly = typeof(MainWindow).Assembly;
        // Only the profile location is supplied by the test, outside customer source.
        var profileType = assembly.GetType("Trace.Browser.SessionProfile", throwOnError: true)!;
        using var profile = (IDisposable)Activator.CreateInstance(profileType, Private, null, [profilePath], CultureInfo.InvariantCulture)!;
        var application = new Trace.Browser.App { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        application.InitializeComponent();
        SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext(application.Dispatcher));
        var window = (Window)Activator.CreateInstance(typeof(MainWindow), Private, null, [profile], CultureInfo.InvariantCulture)!;
        window.ShowActivated = false;
        ((WebView2)window.FindName("Web")).CoreWebView2InitializationCompleted += (_, args) =>
            Console.WriteLine("INTEGRATED_WEBVIEW_INITIALIZED success=" + args.IsSuccess + " type=" + args.InitializationException?.GetType().Name);
        var failures = 0;
        window.Loaded += async (_, _) =>
        {
            SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext(window.Dispatcher));
            object? controller = null;
            Delegate? callback = null;
            EventInfo? completed = null;
            var cases = new List<object>();
            try
            {
                var web = (WebView2)window.FindName("Web");
                await Until(() => Field(window, "_interaction") is not null, "product load");
                Stage = "SUBSCRIBE";
                controller = Field(window, "_interaction")!;
                completed = controller.GetType().GetEvent("Completed")!;
                callback = Delegate.CreateDelegate(completed.EventHandlerType!, typeof(Driver).GetMethod(nameof(Observe), BindingFlags.Static | BindingFlags.NonPublic)!);
                completed.AddEventHandler(controller, callback);
                Stage = "UNLOCK";
                ((PasswordBox)window.FindName("TokenBox")).Password = token;
                ClickButton(window, "UnlockButton");
                await Until(() => (bool)(Field(window, "_ready") ?? false) &&
                    Field(window, "_liveSource")!.GetType().GetProperty("State")!.GetValue(Field(window, "_liveSource")) as string == "READY", "authenticated product unlock and registries");
                var core = web.CoreWebView2;
                // Wait for the production window's initial about:blank navigation.
                await Task.Delay(300);
                // Independent test receiver: count only the fixture's structural route.
                // No raw request ID, URL, header, body or CDP event is retained.
                core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent").DevToolsProtocolEventReceived += (_, args) =>
                {
                    using var eventDocument = JsonDocument.Parse(args.ParameterObjectAsJson);
                    var request = eventDocument.RootElement.GetProperty("request");
                    if (Uri.TryCreate(request.GetProperty("url").GetString(), UriKind.Absolute, out var url) &&
                        url.AbsolutePath == "/api/accounts/history") HistoryRequests++;
                };
                Stage = "NAVIGATE";
                await Navigate(core, origin + "/");
                Stage = "P1";
                cases.Add(await Capture(window, controller, core, "P1", "document.querySelector('#historyAction strong')"));
                // Page-only adversary. Does not change customer source/snapshot on disk.
                // Ground truth: localOnly changes one output and never invokes fetch.
                await core.ExecuteScriptAsync("document.getElementById('localAction').setAttribute('data-trace-id', " + JsonSerializer.Serialize(traceId) + ")");
                Stage = "N16_LOCAL_FORGED_ID";
                cases.Add(await Capture(window, controller, core, "N16_LOCAL_FORGED_ID", "document.getElementById('localAction')"));
                if (config.TryGetProperty("staticStops", out var stops) && stops.GetBoolean())
                {
                    // F-01: genuine static elements; the static backend tail stops.
                    foreach (var id in new[] { "statementAction", "limitsAction", "auditAction" })
                    {
                        Stage = id;
                        cases.Add(await Capture(window, controller, core, id, "document.getElementById(" + JsonSerializer.Serialize(id) + ")"));
                    }
                }
                if (config.TryGetProperty("backendCases", out var extended) && extended.GetBoolean())
                {
                    foreach (var id in new[] { "wrongSource", "unrelated", "two", "repeat", "async", "dynamicRoute", "dynamicMethod", "xhr" })
                    {
                        await core.ExecuteScriptAsync("document.getElementById(" + JsonSerializer.Serialize(id) + ").setAttribute('data-trace-id', " + JsonSerializer.Serialize(traceId) + ")");
                        Stage = id;
                        cases.Add(await Capture(window, controller, core, id, "document.getElementById(" + JsonSerializer.Serialize(id) + ")"));
                    }
                    await Navigate(core, origin + "/");
                    await core.ExecuteScriptAsync("(() => { const native=window.fetch; window.fetch=function(...args){return native(...args)}; document.getElementById('historyAction').setAttribute('data-trace-id', " + JsonSerializer.Serialize(traceId) + "); })()");
                    Stage = "monkey";
                    cases.Add(await Capture(window, controller, core, "monkey", "document.getElementById('historyAction')"));
                }
                File.WriteAllText(reportPath, JsonSerializer.Serialize(new { schema = "trace.integrated.product-observation/1", runtime = core.Environment.BrowserVersionString, cases }));
                Console.WriteLine("INTEGRATED_PRODUCT_OBSERVATIONS_WRITTEN cases=" + cases.Count);
            }
            catch (Exception error)
            {
                failures++;
                // Fixed code/type only. No customer source, token or exception message.
                var methods = new StackTrace(error).GetFrames()?.Take(5).Select(frame => frame.GetMethod()?.DeclaringType?.Name + "." + frame.GetMethod()?.Name).ToArray();
                var productStatus = Status(window);
                var environmentExists = Field(window, "_environment") is not null;
                bool? coreExists;
                try { coreExists = ((WebView2)window.FindName("Web")).CoreWebView2 is not null; }
                catch (InvalidOperationException) { coreExists = null; }
                File.WriteAllText(reportPath, JsonSerializer.Serialize(new { schema = "trace.integrated.product-observation/1", error = error.GetType().Name, stage = Stage, methods, navigationError = NavigationError, productStatus, environmentExists, coreExists, cases }));
                Console.WriteLine("INTEGRATED_DRIVER_FAILED type=" + error.GetType().Name + " stage=" + Stage + " navigation=" + NavigationError + " methods=" + string.Join(",", methods ?? []) + " productStatus=" + productStatus + " env=" + environmentExists + " core=" + coreExists);
            }
            finally
            {
                if (controller is not null && callback is not null) completed?.RemoveEventHandler(controller, callback);
                window.Close();
                application.Shutdown(failures == 0 ? 0 : 1);
            }
        };
        return application.Run(window);
    }

    private static object? Field(object instance, string name) => instance.GetType().GetField(name, Private)!.GetValue(instance);
    private static void Observe(object outcome) => Outcomes.Add(JsonSerializer.SerializeToElement(outcome, outcome.GetType()));
    private static void ClickButton(Window window, string name) => ((Button)window.FindName(name)).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
    private static string Status(Window window) => ((TextBlock)window.FindName("StatusLine")).Text;

    private static async Task<object> Capture(Window window, object controller, CoreWebView2 core, string name, string element)
    {
        var before = Outcomes.Count;
        ClickButton(window, "NextInteractionButton");
        await Until(() => (bool)(controller.GetType().GetProperty("IsArmed")!.GetValue(controller) ?? false), "product arm");
        HistoryRequests = 0;
        var timer = Stopwatch.StartNew();
        var raw = await core.ExecuteScriptAsync($"(() => {{ const e = ({element}); e.scrollIntoView({{block:'center'}}); const r=e.getBoundingClientRect(); return [r.left+r.width/2,r.top+r.height/2]; }})()");
        var coordinates = JsonDocument.Parse(raw).RootElement;
        var x = coordinates[0].GetDouble(); var y = coordinates[1].GetDouble();
        foreach (var kind in new[] { "mouseMoved", "mousePressed", "mouseReleased" })
        {
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type = kind, x, y, button = kind == "mouseMoved" ? "none" : "left", clickCount = kind == "mouseMoved" ? 0 : 1 }));
            if (kind == "mouseMoved") await Task.Delay(50);
        }
        await Until(() => Outcomes.Count > before && !Status(window).StartsWith("Kanit sorgulaniyor", StringComparison.Ordinal), "product outcome and visible panel");
        var panel = (StackPanel)window.FindName("EvidencePanel");
        var text = new List<string>();
        Collect(panel, text);
        var outcome = Outcomes[before];
        Console.WriteLine("INTEGRATED_CASE name=" + name + " status=" + outcome.GetProperty("Status").GetString() + " panel=" + Status(window).Split('\n')[0]);
        var localChanged = name == "N16_LOCAL_FORGED_ID" &&
            await core.ExecuteScriptAsync("document.getElementById('localResult').textContent === 'Yerel görünüm açıldı'") == "true";
        return new { name, elapsedMs = timer.Elapsed.TotalMilliseconds, outcome, historyRequests = HistoryRequests, localChanged,
            panelStatus = Status(window), panelText = text };
    }

    private static void Collect(DependencyObject element, List<string> result)
    {
        if (element is TextBlock text) result.Add(text.Text);
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(element); i++) Collect(VisualTreeHelper.GetChild(element, i), result);
    }
    private static async Task Until(Func<bool> predicate, string stage)
    {
        var timer = Stopwatch.StartNew();
        while (!predicate())
        {
            if (timer.Elapsed > TimeSpan.FromSeconds(40)) throw new TimeoutException(stage);
            await Task.Delay(50);
        }
    }
    private static async Task Navigate(CoreWebView2 core, string url)
    {
        var done = new TaskCompletionSource<bool>();
        void Handler(object? sender, CoreWebView2NavigationCompletedEventArgs args)
        {
            NavigationError = args.WebErrorStatus.ToString();
            done.TrySetResult(args.IsSuccess);
        }
        core.NavigationCompleted += Handler;
        try
        {
            core.Navigate(url);
            if (!await done.Task.WaitAsync(TimeSpan.FromSeconds(40))) throw new InvalidOperationException();
            await Task.Delay(200);
        }
        finally { core.NavigationCompleted -= Handler; }
    }
}
