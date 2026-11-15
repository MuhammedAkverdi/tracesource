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

// Integrated V12.7 R2 test driver of the ACTUAL product window, assembly and routed UI actions.
// It executes a scripted list of steps (navigate / script / click / signal). Reflection reads
// internal outcomes; it never fabricates an authority, stream or evidence value. Request counts
// come from an INDEPENDENT CDP receiver that keeps only path/port counters (no URL, header, body).
internal static class Driver
{
    private const BindingFlags Private = BindingFlags.Instance | BindingFlags.NonPublic;
    private static readonly List<JsonElement> Outcomes = [];
    private static readonly Dictionary<string, int> Requests = [];
    private static int ControlPlaneRequests;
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
        var profilePath = config.GetProperty("profile").GetString()!;
        var controlPort = config.GetProperty("controlPort").GetInt32();
        Directory.CreateDirectory(profilePath);
        var assembly = typeof(MainWindow).Assembly;
        var profileType = assembly.GetType("Trace.Browser.SessionProfile", throwOnError: true)!;
        using var profile = (IDisposable)Activator.CreateInstance(profileType, Private, null, [profilePath], CultureInfo.InvariantCulture)!;
        var application = new Trace.Browser.App { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        application.InitializeComponent();
        SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext(application.Dispatcher));
        var window = (Window)Activator.CreateInstance(typeof(MainWindow), Private, null, [profile], CultureInfo.InvariantCulture)!;
        window.ShowActivated = false;
        ((WebView2)window.FindName("Web")).CoreWebView2InitializationCompleted += (_, args) =>
            Console.WriteLine("INTEGRATED_R2_WEBVIEW_INITIALIZED success=" + args.IsSuccess + " type=" + args.InitializationException?.GetType().Name);
        var failures = 0;
        window.Loaded += async (_, _) =>
        {
            SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext(window.Dispatcher));
            object? controller = null;
            Delegate? callback = null;
            EventInfo? completed = null;
            var cases = new List<object>();
            var steps = config.GetProperty("steps");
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
                await Task.Delay(300);
                core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent").DevToolsProtocolEventReceived += (_, e) =>
                {
                    using var eventDocument = JsonDocument.Parse(e.ParameterObjectAsJson);
                    var request = eventDocument.RootElement.GetProperty("request");
                    if (!Uri.TryCreate(request.GetProperty("url").GetString(), UriKind.Absolute, out var url)) return;
                    if (url.Port == controlPort) ControlPlaneRequests++;
                    Requests[url.AbsolutePath] = Requests.GetValueOrDefault(url.AbsolutePath) + 1;
                };
                var index = 0;
                foreach (var step in steps.EnumerateArray())
                {
                    index++;
                    var op = step.GetProperty("op").GetString()!;
                    Stage = op + ":" + (step.TryGetProperty("name", out var stepName) ? stepName.GetString() : index.ToString(CultureInfo.InvariantCulture));
                    if (op == "navigate")
                    {
                        await Navigate(core, origin + step.GetProperty("path").GetString());
                    }
                    else if (op == "script")
                    {
                        await core.ExecuteScriptAsync(step.GetProperty("js").GetString()!);
                        if (step.TryGetProperty("delayMs", out var delay)) await Task.Delay(delay.GetInt32());
                    }
                    else if (op == "signal")
                    {
                        // Harness-side test action (e.g. a disk change after the snapshot). Never TRACE behavior.
                        var signal = reportPath + ".signal";
                        var ack = reportPath + ".ack";
                        File.WriteAllText(signal, step.GetProperty("name").GetString()!);
                        var wait = Stopwatch.StartNew();
                        while (!File.Exists(ack))
                        {
                            if (wait.Elapsed > TimeSpan.FromSeconds(120)) throw new TimeoutException("signal");
                            await Task.Delay(100);
                        }
                        File.Delete(ack);
                        File.Delete(signal);
                    }
                    else if (op == "click")
                    {
                        cases.Add(await Capture(window, controller, core, step));
                    }
                    else throw new InvalidOperationException("STEP_UNKNOWN");
                }
                File.WriteAllText(reportPath, JsonSerializer.Serialize(new { schema = "trace.integrated.r2.product-observation/1", runtime = core.Environment.BrowserVersionString, cases }));
                Console.WriteLine("INTEGRATED_R2_OBSERVATIONS_WRITTEN cases=" + cases.Count);
            }
            catch (Exception error)
            {
                failures++;
                var methods = new StackTrace(error).GetFrames()?.Take(5).Select(frame => frame.GetMethod()?.DeclaringType?.Name + "." + frame.GetMethod()?.Name).ToArray();
                var productStatus = Status(window);
                File.WriteAllText(reportPath, JsonSerializer.Serialize(new { schema = "trace.integrated.r2.product-observation/1", error = error.GetType().Name, stage = Stage, methods, navigationError = NavigationError, productStatus, cases }));
                Console.WriteLine("INTEGRATED_R2_DRIVER_FAILED type=" + error.GetType().Name + " stage=" + Stage + " navigation=" + NavigationError + " methods=" + string.Join(",", methods ?? []) + " productStatus=" + productStatus);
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

    private static async Task<object> Capture(Window window, object controller, CoreWebView2 core, JsonElement step)
    {
        var name = step.GetProperty("name").GetString()!;
        var before = Outcomes.Count;
        foreach (var script in Scripts(step, "pre")) await core.ExecuteScriptAsync(script);
        ClickButton(window, "NextInteractionButton");
        // After snapshot drift the product refuses to arm at all (sticky TRACE_STOPPED): a legitimate fail-closed observation.
        var armFailureOk = step.TryGetProperty("armFailureOk", out var armOptional) && armOptional.GetBoolean();
        try
        {
            await Until(() => (bool)(controller.GetType().GetProperty("IsArmed")!.GetValue(controller) ?? false), "product arm", armFailureOk ? TimeSpan.FromSeconds(15) : null);
        }
        catch (TimeoutException) when (armFailureOk)
        {
            var refused = new List<string>();
            Collect((StackPanel)window.FindName("EvidencePanel"), refused);
            Console.WriteLine("INTEGRATED_R2_CASE name=" + name + " armed=False panel=" + Status(window).Split((char)10)[0]);
            return new { name, elapsedMs = 0d, observed = false, armed = false, outcome = (JsonElement?)null, requests = new Dictionary<string, int>(), controlPlaneRequests = 0,
                afterValue = (string?)null, panelStatus = Status(window), panelText = refused };
        }
        Requests.Clear();
        ControlPlaneRequests = 0;
        foreach (var script in Scripts(step, "armed")) { await core.ExecuteScriptAsync(script); await Task.Delay(60); }
        var timer = Stopwatch.StartNew();
        var raw = step.TryGetProperty("point", out var point)
            ? await core.ExecuteScriptAsync(point.GetString()!)
            : await core.ExecuteScriptAsync($"(() => {{ const e = ({step.GetProperty("element").GetString()}); e.scrollIntoView({{block:'center'}}); const r=e.getBoundingClientRect(); return [r.left+r.width/2,r.top+r.height/2]; }})()");
        var coordinates = JsonDocument.Parse(raw).RootElement;
        var x = coordinates[0].GetDouble(); var y = coordinates[1].GetDouble();
        foreach (var kind in new[] { "mouseMoved", "mousePressed", "mouseReleased" })
        {
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type = kind, x, y, button = kind == "mouseMoved" ? "none" : "left", clickCount = kind == "mouseMoved" ? 0 : 1 }));
            if (kind == "mouseMoved") await Task.Delay(50);
        }
        var noOutcomeOk = step.TryGetProperty("noOutcomeOk", out var optional) && optional.GetBoolean();
        var timeout = TimeSpan.FromSeconds(step.TryGetProperty("timeoutSeconds", out var seconds) ? seconds.GetInt32() : 40);
        var observed = true;
        try
        {
            await Until(() => Outcomes.Count > before && !Status(window).StartsWith("Kanit sorgulaniyor", StringComparison.Ordinal), "product outcome and visible panel", timeout);
        }
        catch (TimeoutException) when (noOutcomeOk) { observed = false; }
        var elapsed = timer.Elapsed.TotalMilliseconds;
        foreach (var script in Scripts(step, "post")) await core.ExecuteScriptAsync(script);
        string? afterValue = null;
        if (step.TryGetProperty("after", out var after)) afterValue = await core.ExecuteScriptAsync(after.GetString()!);
        var text = new List<string>();
        var panel = (StackPanel)window.FindName("EvidencePanel");
        Collect(panel, text);
        JsonElement? outcome = observed ? Outcomes[before] : null;
        Console.WriteLine("INTEGRATED_R2_CASE name=" + name + " observed=" + observed + " status=" + (outcome?.GetProperty("Status").GetString() ?? "-") + " panel=" + Status(window).Split('\n')[0]);
        return new { name, elapsedMs = elapsed, observed, outcome, requests = new Dictionary<string, int>(Requests), controlPlaneRequests = ControlPlaneRequests, afterValue,
            panelStatus = Status(window), panelText = text };
    }

    private static IEnumerable<string> Scripts(JsonElement step, string key) =>
        step.TryGetProperty(key, out var list) ? list.EnumerateArray().Select(item => item.GetString()!).ToList() : [];

    private static void Collect(DependencyObject element, List<string> result)
    {
        if (element is TextBlock text) result.Add(text.Text);
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(element); i++) Collect(VisualTreeHelper.GetChild(element, i), result);
    }

    private static async Task Until(Func<bool> predicate, string stage, TimeSpan? limit = null)
    {
        var timer = Stopwatch.StartNew();
        while (!predicate())
        {
            if (timer.Elapsed > (limit ?? TimeSpan.FromSeconds(40))) throw new TimeoutException(stage);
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
