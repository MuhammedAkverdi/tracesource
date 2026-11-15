using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using System.Windows;
using System.Reflection;
using System.Windows.Controls;
using System.Windows.Media;

namespace TraceExternalObserver;

internal sealed class Plan
{
    public bool UseTrace { get; set; }
    public string Origin { get; set; } = "";
    public string? UserDataFolder { get; set; }
    public string ReportPath { get; set; } = "";
    public string? PrivateValuesFile { get; set; }
    public int DefaultSettleMs { get; set; } = 900;
    public int DefaultTimeoutMs { get; set; } = 15000;
    public List<Step> Steps { get; set; } = [];
}

internal sealed class Step
{
    public string Type { get; set; } = "";
    public string? CaseId { get; set; }
    public string? Path { get; set; }
    public string? Script { get; set; }
    public string? Expression { get; set; }
    public string? ElementExpression { get; set; }
    public string? Pre { get; set; }
    public string? Post { get; set; }
    public string? Value { get; set; }
    public int? SettleMs { get; set; }
    public int? PostObserveMs { get; set; }
    public int? TimeoutMs { get; set; }
    public string? NavigationKind { get; set; }
}

internal sealed class RunReport
{
    public string Observer { get; set; } = "native-webview2-observer/1";
    public string Origin { get; set; } = "";
    public DateTimeOffset StartedUtc { get; set; } = DateTimeOffset.UtcNow;
    public long SessionSetupMs { get; set; }
    public List<StepResult> Steps { get; set; } = [];
}

internal sealed class StepResult
{
    public int Number { get; set; }
    public string Type { get; set; } = "";
    public string? CaseId { get; set; }
    public string Status { get; set; } = "executed";
    public string? NotExecutedReason { get; set; }
    public bool? Pre { get; set; }
    public bool? Post { get; set; }
    public bool Navigated { get; set; }
    public string Path { get; set; } = "/";
    public string? InputMethod { get; set; }
    public bool? TrustedInputDispatched { get; set; }
    public List<RequestObservation> Requests { get; set; } = [];
    public string? CaptureId { get; set; }
    public string? ExpectedInteractionId { get; set; }
    public Dictionary<string, object?>? Trace { get; set; }
    public bool ClickObservationValid { get; set; }
    public int ObservedTrustedClicks { get; set; }
    public int ObservedSyntheticClicks { get; set; }
    public long ObservationWindowMs { get; set; }
    public long PreparationWindowMs { get; set; }
    public string? Key { get; set; }
    public NativeSubmitObservation? NativeSubmit { get; set; }
    public List<string> Infrastructure { get; set; } = [];
    public Dictionary<string, long> TimingsMs { get; set; } = [];
    public string? ArmStatusCode { get; set; }
}

internal sealed class NativeSubmitObservation
{
    public bool Valid { get; set; }
    public List<NativeSubmitRecord> Records { get; set; } = [];
    public List<NativeNavigationReason> NavigationReasons { get; set; } = [];
}

internal sealed class NativeSubmitRecord
{
    public bool Trusted { get; set; }
    public bool SubmitterIsClickTarget { get; set; }
    public bool InDefaultActionWindow { get; set; }
    public bool DefaultPrevented { get; set; }
    public string Method { get; set; } = "";
    public string PathId { get; set; } = "";
    public string? Via { get; set; }
}

internal sealed class NativeNavigationReason
{
    public string Reason { get; set; } = "";
    public string? FrameId { get; set; }
    public bool IsMainFrame { get; set; }
}

internal sealed record RequestObservation(int Number, string Method, string Path, string Type, bool StaticAsset, string PathId,
    string CaptureId, string? BrowserRequest, string? BrowserFrame, string? BrowserLoader, string? InitiatorType, bool Redirect, string? InteractionId)
{
    public string? BrowserScript { get; init; }
    public bool SoleSynchronousFrame { get; init; }
}

internal sealed class ObserverWindow : Window
{
    private readonly WebView2 _web = new();
    private readonly Window? _product;
    private readonly IDisposable? _productProfile;
    private readonly List<JsonElement> _outcomes = [];
    private object? _controller;
    private const BindingFlags Private = BindingFlags.Instance | BindingFlags.NonPublic;
    private int _outcomeBefore;
    private bool _traceArmed;
    private string? _traceArmIdentity;
    private readonly Plan _plan;
    private readonly Uri _origin;
    private readonly string _reportPath;
    private readonly string? _profilePath;
    private readonly Dictionary<string, string> _privateValues;
    private int _navigationStarts;
    private string? _lastNavigationFailure;

    public int ExitCode { get; private set; }

    public ObserverWindow(string planFile, Plan plan)
    {
        _plan = plan;
        _origin = ValidateOrigin(plan.Origin);
        _reportPath = Path.GetFullPath(ResolveRelative(planFile, plan.ReportPath));
        _profilePath = string.IsNullOrWhiteSpace(plan.UserDataFolder)
            ? null
            : Path.GetFullPath(ResolveRelative(planFile, plan.UserDataFolder));
        _privateValues = LoadPrivateValues(planFile, plan.PrivateValuesFile);
        Title = "External Repository Observer";
        Width = 1280;
        Height = 900;
        if (plan.UseTrace) {
            var assembly = typeof(Trace.Browser.Ui.MainWindow).Assembly;
            var profileType = assembly.GetType("Trace.Browser.SessionProfile", true)!;
            var profilePath = _profilePath ?? Path.Combine(Path.GetTempPath(), "trace-e1-score-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(profilePath);
            _productProfile = (IDisposable)Activator.CreateInstance(profileType, Private, null, [profilePath], System.Globalization.CultureInfo.InvariantCulture)!;
            _product = (Window)Activator.CreateInstance(typeof(Trace.Browser.Ui.MainWindow), Private, null, [_productProfile], System.Globalization.CultureInfo.InvariantCulture)!;
            _product.ShowActivated = false;
            _product.Width = 1800; _product.Height = 1000;
            _web = (WebView2)_product.FindName("Web");
            Width = 1; Height = 1; ShowInTaskbar = false; Opacity = 0;
        } else Content = _web;
        Loaded += OnLoaded;
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        var report = new RunReport { Origin = SafeOrigin(_origin) };
        try
        {
            var profile = _profilePath is null
                ? Path.Combine(Path.GetTempPath(), $"trace-external-observer-profile-{Guid.NewGuid():N}")
                : _profilePath;
            Directory.CreateDirectory(profile);
            if (_product is not null) {
                _product.Show();
                await WaitAsync(() => Field(_product, "_interaction") is not null, 60000);
                _controller = Field(_product, "_interaction")!;
                var completed = _controller.GetType().GetEvent("Completed")!;
                var callback = Delegate.CreateDelegate(completed.EventHandlerType!, this, GetType().GetMethod(nameof(ObserveTrace), Private)!);
                completed.AddEventHandler(_controller, callback);
                ((PasswordBox)_product.FindName("TokenBox")).Password = Console.ReadLine() ?? throw new InvalidOperationException("SESSION_MISSING");
                ProductButton("UnlockButton");
                await WaitAsync(() => (bool)(Field(_product, "_ready") ?? false), 120000);
                report.SessionSetupMs = (long)(_product.GetType().GetProperty("LastSessionSetupMs")?.GetValue(_product) ?? 0L);
                await Task.Delay(1000);
            } else {
                var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                await _web.EnsureCoreWebView2Async(environment);
            }
            _web.CoreWebView2.Settings.AreDefaultScriptDialogsEnabled = false;
            _web.CoreWebView2.ScriptDialogOpening += (_, args) => args.Accept();
            _web.CoreWebView2.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            _web.CoreWebView2.WebResourceRequested += (_, args) => {
                if (Uri.TryCreate(args.Request.Uri, UriKind.Absolute, out var resource) && resource.Scheme is "http" or "https" && !IsSameOrigin(args.Request.Uri))
                    args.Response = _web.CoreWebView2.Environment.CreateWebResourceResponse(new MemoryStream(), 403, "E1_LOCAL_ONLY", "");
            };
            _web.CoreWebView2.NavigationStarting += (_, args) =>
            {
                if (!IsSameOrigin(args.Uri))
                {
                    args.Cancel = true;
                    _lastNavigationFailure = "cross_origin_navigation_blocked";
                    return;
                }
                Interlocked.Increment(ref _navigationStarts);
            };
            _web.CoreWebView2.NavigationCompleted += (_, args) =>
            {
                _lastNavigationFailure = args.IsSuccess ? null : $"webview_{args.WebErrorStatus}";
            };

            for (var i = 0; i < _plan.Steps.Count; i++)
            {
                var step = _plan.Steps[i];
                var result = NewResult(i + 1, step);
                report.Steps.Add(result);
                var preparesTrace = _product is not null && IsCase(step.CaseId) && step.Type is "click" or "type" or "key";
                var abortPendingPreparation = false;
                var abortPendingOutcome = false;
                try
                {
                    // Preparation and input share the outer case fence, while
                    // native input/post retain their original deadline. A cold
                    // arm must finish before any input is dispatched.
                    async Task RunPreparedStepAsync()
                    {
                        if (IsCase(step.CaseId) && step.Type is "click" or "type" or "key")
                            await PrepareCaptureAsync(step, result);
                        await RunStepAsync(step, result).WaitAsync(TimeSpan.FromMilliseconds(
                            step.TimeoutMs ?? _plan.DefaultTimeoutMs));
                    }
                    await RunPreparedStepAsync().WaitAsync(TimeSpan.FromMilliseconds(
                        TracePreparationTiming.StepBudgetMs(step.TimeoutMs ?? _plan.DefaultTimeoutMs, preparesTrace)));
                }
                catch (Exception ex)
                {
                    result.Status = "infrastructure_error";
                    result.Infrastructure.Add($"step_{ExceptionKind(ex)}");
                    ExitCode = 1;
                    // WaitAsync cannot cancel product preparation. End this run on
                    // timeout so its unfinished arm cannot contaminate a later case.
                    abortPendingPreparation = preparesTrace && ex is TimeoutException;
                }
                if (_product is not null && IsCase(step.CaseId) && step.Type is "click" or "type" or "key") {
                    if (_traceArmed) {
                        // Upstream 0e3861c8: a cold outcome has its own bounded
                        // budget; an unfinished outcome must not cross cases.
                        try { await WaitAsync(() => { lock (_outcomes) return _outcomes.Count > _outcomeBefore && !((TextBlock)_product.FindName("StatusLine")).Text.StartsWith("Kanit sorgulaniyor"); }, TracePreparationTiming.OutcomeBudgetMs); }
                        catch (TimeoutException) {
                            result.Infrastructure.Add("trace_outcome_timeout");
                            ExitCode = 1;
                            abortPendingOutcome = true;
                        }
                    }
                    await Task.Delay(400);
                    result.Trace = result.Status == "executed" ? TraceSummary() : new Dictionary<string, object?> { ["armed"] = false, ["observed"] = false };
                    result.Trace["captureId"] = result.CaptureId;
                    result.Trace["expectedInteractionId"] = result.ExpectedInteractionId;
                    if (_controller is not null && (bool)(_controller.GetType().GetProperty("IsArmed")!.GetValue(_controller) ?? false))
                        _controller.GetType().GetMethod("Disarm")!.Invoke(_controller, [true]);
                }
                await EndUiObservationAsync(result);
                result.Path = CurrentPath();
                Console.WriteLine("E1_STEP " + (step.CaseId ?? "SETUP") + " " + step.Type + " " + result.Status);
                if (abortPendingPreparation || abortPendingOutcome) break;
            }
        }
        catch (Exception ex)
        {
            report.Steps.Add(new StepResult
            {
                Number = report.Steps.Count + 1,
                Type = "startup",
                Status = "infrastructure_error",
                Path = "/",
                Infrastructure = [$"startup_{ExceptionKind(ex)}"]
            });
            ExitCode = 1;
        }
        finally
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(_reportPath)!);
                await File.WriteAllTextAsync(_reportPath, JsonSerializer.Serialize(report, JsonOptions));
            }
            catch
            {
                ExitCode = 1;
            }
            _product?.Close();
            _productProfile?.Dispose();
            Close();
        }
    }

    private async Task RunStepAsync(Step step, StepResult result)
    {
        var timeout = Clamp(step.TimeoutMs ?? _plan.DefaultTimeoutMs, 1000, 60000);
        switch (step.Type.ToLowerInvariant())
        {
            case "navigate":
            {
                var uri = ResolveLocalPath(step.Path ?? "/");
                var before = Volatile.Read(ref _navigationStarts);
                var completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                void Completed(object? _, CoreWebView2NavigationCompletedEventArgs args) => completion.TrySetResult();
                _web.CoreWebView2.NavigationCompleted += Completed;
                try
                {
                    _web.CoreWebView2.Navigate(uri.AbsoluteUri);
                    await completion.Task.WaitAsync(TimeSpan.FromMilliseconds(timeout));
                }
                finally
                {
                    _web.CoreWebView2.NavigationCompleted -= Completed;
                }
                result.Navigated = Volatile.Read(ref _navigationStarts) > before;
                if (_lastNavigationFailure is not null)
                    result.Infrastructure.Add(_lastNavigationFailure);
                break;
            }
            case "script":
                await _web.CoreWebView2.ExecuteScriptAsync(Substitute(step.Script ?? ""));
                await Task.Delay(Clamp(step.SettleMs ?? 0, 0, 15000));
                break;
            case "readbool":
                result.Post = await EvalBooleanAsync(Substitute(step.Expression ?? ""));
                break;
            case "click":
                await RunClickAsync(step, result, timeout);
                break;
            case "type":
                await RunTypeAsync(step, result, timeout);
                break;
            case "key":
                await RunKeyAsync(step, result, timeout);
                break;
            case "idle":
                // No input: baseline of background requests for the current page/settle window.
                await CaptureAsync(step, result, () => Task.CompletedTask);
                break;
            default:
                result.Status = "infrastructure_error";
                result.Infrastructure.Add("unsupported_step_type");
                ExitCode = 1;
                break;
        }
    }

    private async Task RunClickAsync(Step step, StepResult result, int timeout)
    {
        if (!string.IsNullOrWhiteSpace(step.Pre))
        {
            result.Pre = await EvalBooleanAsync(Substitute(step.Pre));
            if (result.Pre != true)
            {
                result.Status = "not_executed";
                result.NotExecutedReason = "precondition_false";
                return;
            }
        }

        var element = await GetElementPointAsync(Substitute(step.ElementExpression ?? ""));
        if (element is null)
        {
            result.Status = "not_executed";
            result.NotExecutedReason = "selector_missing_or_not_visible";
            return;
        }

        await CaptureAsync(step, result, async () =>
        {
            await DispatchMouseClickAsync(element.Value.X, element.Value.Y);
            result.InputMethod = "Input.dispatchMouseEvent";
            result.TrustedInputDispatched = true;
        });
        if (result.Post is null && !string.IsNullOrWhiteSpace(step.Post))
            result.Post = await EvalBooleanAsync(Substitute(step.Post));
    }

    private async Task PrepareCaptureAsync(Step step, StepResult result)
    {
        if (result.CaptureId != null) return;
        result.CaptureId = Guid.NewGuid().ToString("N");
        var preparationTimer = Stopwatch.StartNew();
        var phase = Stopwatch.StartNew();
        await BeginUiObservationAsync();
        result.TimingsMs["observer"] = phase.ElapsedMilliseconds;
        phase.Restart();
        await ArmTraceAsync(step);
        result.TimingsMs["arm"] = phase.ElapsedMilliseconds;
        result.PreparationWindowMs = preparationTimer.ElapsedMilliseconds;
        if (_product?.GetType().GetProperty("LastArmTimingsMs")?.GetValue(_product) is Dictionary<string, long> timings)
            foreach (var name in new[] { "bindings", "templates", "attributes", "registry", "bridge", "capture" })
                if (timings.TryGetValue(name, out var duration)) result.TimingsMs["product_" + name] = duration;
        if (_product?.FindName("StatusLine") is TextBlock armStatus) {
            // Only fixed product stop codes, never arbitrary rendered text.
            var match = Regex.Match(armStatus.Text, @"^TRACE_STOPPED / ([A-Z0-9_]{1,100})$");
            result.ArmStatusCode = match.Success ? match.Groups[1].Value : null;
        }
    }

    private async Task CaptureAsync(Step step, StepResult result, Func<Task> action)
    {
        await PrepareCaptureAsync(step, result);
        var phase = Stopwatch.StartNew();
        var authority = _controller?.GetType().GetProperty("StreamingAuthority", Private)?.GetValue(_controller);
        result.ExpectedInteractionId = authority?.GetType().GetProperty("ArmId")?.GetValue(authority) as string;
        var beforeNav = Volatile.Read(ref _navigationStarts);
        var requests = new List<RequestObservation>();
        var failures = new Dictionary<string, int>(StringComparer.Ordinal);
        var requestReceiver = _web.CoreWebView2.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent");
        var failureReceiver = _web.CoreWebView2.GetDevToolsProtocolEventReceiver("Network.loadingFailed");
        EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> requestHandler = (_, args) =>
        {
            try
            {
                using var doc = JsonDocument.Parse(args.ParameterObjectAsJson);
                var req = doc.RootElement.GetProperty("request");
                var method = req.GetProperty("method").GetString() ?? "OTHER";
                var uriText = req.GetProperty("url").GetString() ?? "";
                if (!IsSameOrigin(uriText)) return;
                lock (requests)
                {
                    if (requests.Count < 1000)
                        requests.Add(new RequestObservation(requests.Count + 1, SafeMethod(method), SanitizePath(uriText), SafeType(doc.RootElement.TryGetProperty("type", out var typeProperty) ? typeProperty.GetString() : null), IsStaticAsset(uriText), PathId(uriText), result.CaptureId,
                            BrowserId(doc.RootElement, "requestId", "request"), BrowserId(doc.RootElement, "frameId", "frame"), BrowserId(doc.RootElement, "loaderId", "loader"),
                            doc.RootElement.TryGetProperty("initiator", out var initiator) && initiator.ValueKind == JsonValueKind.Object && initiator.TryGetProperty("type", out var initType) && initType.GetString() is "other" or "script" or "parser" or "preload" ? initType.GetString() : null,
                            doc.RootElement.TryGetProperty("redirectResponse", out var redirectElement) && redirectElement.ValueKind == JsonValueKind.Object, result.ExpectedInteractionId)
                            { BrowserScript = IndependentScript(doc.RootElement), SoleSynchronousFrame = IndependentScript(doc.RootElement) is not null });
                }
            }
            catch { lock (failures) failures["NETWORK_PARSE"] = failures.GetValueOrDefault("NETWORK_PARSE") + 1; }
        };
        EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> failureHandler = (_, args) =>
        {
            try
            {
                using var doc = JsonDocument.Parse(args.ParameterObjectAsJson);
                var raw = doc.RootElement.GetProperty("errorText").GetString() ?? "";
                var match = Regex.Match(raw, @"net::ERR_[A-Z0-9_]+", RegexOptions.CultureInvariant);
                var code = match.Success ? match.Value[5..] : "OTHER";
                lock (failures) failures[code] = failures.GetValueOrDefault(code) + 1;
            }
            catch { lock (failures) failures["OTHER"] = failures.GetValueOrDefault("OTHER") + 1; }
        };

        requestReceiver.DevToolsProtocolEventReceived += requestHandler;
        failureReceiver.DevToolsProtocolEventReceived += failureHandler;
        var networkEnabled = false;
        var observationTimer = new Stopwatch();
        try
        {
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Network.enable", "{}");
            networkEnabled = true;
            observationTimer.Start();
            phase.Restart();
            await action();
            result.TimingsMs["input"] = phase.ElapsedMilliseconds;
            phase.Restart();
            result.Post = await PostObservationTiming.ObserveAsync(
                Clamp(step.SettleMs ?? _plan.DefaultSettleMs, 0, 15000), step.PostObserveMs,
                string.IsNullOrWhiteSpace(step.Post) ? null : () => EvalBooleanAsync(Substitute(step.Post)));
            result.TimingsMs["post"] = phase.ElapsedMilliseconds;
        }
        finally
        {
            observationTimer.Stop();
            result.ObservationWindowMs = observationTimer.ElapsedMilliseconds;
            if (networkEnabled && !_plan.UseTrace)
            {
                try { await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Network.disable", "{}"); }
                catch { result.Infrastructure.Add("network_disable_failed"); }
            }
            requestReceiver.DevToolsProtocolEventReceived -= requestHandler;
            failureReceiver.DevToolsProtocolEventReceived -= failureHandler;
        }

        lock (requests) result.Requests = [.. requests];
        lock (failures)
            foreach (var failure in failures.OrderBy(x => x.Key))
                result.Infrastructure.Add($"request_failure_{failure.Key}_{failure.Value}");
        result.Navigated = Volatile.Read(ref _navigationStarts) > beforeNav;
    }

    // Trusted keyboard input (Input.dispatchKeyEvent) with the same independent network capture as a click.
    private async Task RunKeyAsync(Step step, StepResult result, int timeout)
    {
        if (!string.IsNullOrWhiteSpace(step.Pre))
        {
            result.Pre = await EvalBooleanAsync(Substitute(step.Pre));
            if (result.Pre != true) { result.Status = "not_executed"; result.NotExecutedReason = "precondition_false"; return; }
        }
        var focused = await EvalBooleanAsync("(() => { const e = (" + Substitute(step.ElementExpression ?? "null") + "); if (!e || !e.focus) return false; e.focus(); return document.activeElement === e; })()");
        if (!focused) { result.Status = "not_executed"; result.NotExecutedReason = "selector_missing_or_not_focusable"; return; }
        var key = step.Value ?? "ArrowDown";
        var code = key switch { "ArrowDown" => 40, "ArrowUp" => 38, "Enter" => 13, "Tab" => 9, _ => throw new InvalidOperationException("unsupported_key") };
        await CaptureAsync(step, result, async () =>
        {
            // Enter: rawKeyDown + char('\r') + keyUp => keypress + implicit form submit. Others stay rawKeyDown (no text).
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                JsonSerializer.Serialize(new { type = "rawKeyDown", key, code = key, windowsVirtualKeyCode = code, nativeVirtualKeyCode = code }));
            if (key == "Enter")
            {
                await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                    JsonSerializer.Serialize(new { type = "char", key, code = key, windowsVirtualKeyCode = code, nativeVirtualKeyCode = code, text = "\r", unmodifiedText = "\r" }));
            }
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                JsonSerializer.Serialize(new { type = "keyUp", key, code = key, windowsVirtualKeyCode = code, nativeVirtualKeyCode = code }));
            result.InputMethod = "Input.dispatchKeyEvent";
            result.TrustedInputDispatched = true;
            result.Key = key;
        });
        if (result.Post is null && !string.IsNullOrWhiteSpace(step.Post))
            result.Post = await EvalBooleanAsync(Substitute(step.Post));
    }

    private async Task RunTypeAsync(Step step, StepResult result, int timeout)
    {
        var point = await GetElementPointAsync(Substitute(step.ElementExpression ?? ""));
        if (point is null)
        {
            result.Status = "not_executed";
            result.NotExecutedReason = "selector_missing_or_not_visible";
            return;
        }
        await CaptureAsync(step, result, async () =>
        {
            await DispatchMouseClickAsync(point.Value.X, point.Value.Y);
            result.InputMethod = "Input.dispatchMouseEvent+Input.insertText";
            result.TrustedInputDispatched = true;
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", JsonSerializer.Serialize(new { type = "rawKeyDown", key = "a", code = "KeyA", modifiers = 2, windowsVirtualKeyCode = 65 }));
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", JsonSerializer.Serialize(new { type = "keyUp", key = "a", code = "KeyA", modifiers = 2, windowsVirtualKeyCode = 65 }));
            var payload = JsonSerializer.Serialize(new { text = Substitute(step.Value ?? "") });
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", payload);
        });
        if (result.Post is null && !string.IsNullOrWhiteSpace(step.Post))
            result.Post = await EvalBooleanAsync(Substitute(step.Post));
    }

    private async Task DispatchMouseClickAsync(double x, double y)
    {
        await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
            JsonSerializer.Serialize(new { type = "mouseMoved", x, y }));
        await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
            JsonSerializer.Serialize(new { type = "mousePressed", x, y, button = "left", clickCount = 1 }));
        await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
            JsonSerializer.Serialize(new { type = "mouseReleased", x, y, button = "left", clickCount = 1 }));
    }

    private async Task<(double X, double Y)?> GetElementPointAsync(string expression)
    {
        if (string.IsNullOrWhiteSpace(expression)) return null;
        // Bounded re-attempt (5s, 250ms): a transient settle race must not read as a missing selector.
        // Fail-closed kept: absent or non-visible after the window still returns null.
        var deadline = Stopwatch.StartNew();
        for (;;)
        {
            var point = await TryGetElementPointOnceAsync(expression);
            if (point is not null) return point;
            if (deadline.ElapsedMilliseconds >= 5000) return null;
            await Task.Delay(250);
        }
    }

    private async Task<(double X, double Y)?> TryGetElementPointOnceAsync(string expression)
    {
        var script = "(() => { const e = (" + expression + "); if (!e || !e.getBoundingClientRect) return null; " +
                     "if (e.scrollIntoView) e.scrollIntoView({block:'center',inline:'center'}); " +
                     "const r=e.getBoundingClientRect(),s=getComputedStyle(e); " +
                     "if (!r.width || !r.height || s.display==='none' || s.visibility==='hidden') return null; " +
                     "return {x:r.left+r.width/2,y:r.top+r.height/2}; })()";
        using var doc = JsonDocument.Parse(await _web.CoreWebView2.ExecuteScriptAsync(script));
        if (doc.RootElement.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined) return null;
        return (doc.RootElement.GetProperty("x").GetDouble(), doc.RootElement.GetProperty("y").GetDouble());
    }

    private async Task<bool> EvalBooleanAsync(string expression)
    {
        if (string.IsNullOrWhiteSpace(expression)) throw new InvalidOperationException("empty_boolean_expression");
        using var doc = JsonDocument.Parse(await _web.CoreWebView2.ExecuteScriptAsync(expression));
        return doc.RootElement.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => throw new InvalidOperationException("expression_did_not_return_boolean")
        };
    }

    private string Substitute(string value) => Regex.Replace(value, @"\$\{([A-Za-z0-9_.-]+)\}", match =>
    {
        if (!_privateValues.TryGetValue(match.Groups[1].Value, out var replacement))
            throw new InvalidOperationException("private_value_missing");
        return replacement;
    }, RegexOptions.CultureInvariant);

    private string CurrentPath() => SanitizePath(_web.CoreWebView2?.Source ?? _origin.AbsoluteUri);

    private static StepResult NewResult(int number, Step step) => new()
    {
        Number = number,
        Type = step.Type.ToLowerInvariant(),
        CaseId = SafeLabel(step.CaseId)
    };

    private Uri ResolveLocalPath(string path)
    {
        var target = Uri.TryCreate(path, UriKind.Absolute, out var absolute) ? absolute : new Uri(_origin, path);
        if (target.Scheme != _origin.Scheme || target.Host != _origin.Host || target.Port != _origin.Port || !string.IsNullOrEmpty(target.UserInfo))
            throw new InvalidOperationException("navigation_outside_configured_origin");
        return target;
    }

    private bool IsSameOrigin(string text)
    {
        return Uri.TryCreate(text, UriKind.Absolute, out var target) &&
               target.Scheme == _origin.Scheme && target.Host == _origin.Host && target.Port == _origin.Port &&
               string.IsNullOrEmpty(target.UserInfo);
    }

    private static Uri ValidateOrigin(string text)
    {
        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) ||
            uri.Scheme is not ("http" or "https") ||
            !string.IsNullOrEmpty(uri.UserInfo) || uri.AbsolutePath != "/" ||
            !string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment))
            throw new InvalidOperationException("invalid_origin");
        var loopback = uri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase) ||
                       IPAddress.TryParse(uri.Host, out var ip) && IPAddress.IsLoopback(ip);
        if (!loopback) throw new InvalidOperationException("origin_must_be_loopback");
        return uri;
    }

    private static string SanitizePath(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri)) return "/";
        var known = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "admin", "api", "customer", "account", "cart", "checkout", "product", "products", "category", "catalog",
            "order", "orders", "wishlist", "compare", "search", "login", "register", "install", "home", "index",
            "news", "blog", "contact", "download", "add", "edit", "create", "update", "delete", "confirm", "payment",
            "shipping", "billing", "return", "review", "address", "vendor", "manufacturer", "topic", "forum", "list",
            "details", "method", "complete", "submit", "subscribe", "estimate", "newsletter", "poll",
            "addproducttocart", "catalog", "compareproducts", "removeproduct", "remove", "updatecart", "onepagecheckout",
            "checkoutasguest", "passwordrecovery", "contactus", "logout", "wishlist", "shoppingcart", "customer", "newsletter",
            "subscribenewsletter", "searchtermautocomplete", "productdetails", "getdetails", "productdetails_attributechange",
            "applydiscountcoupon", "applygiftcardcoupon", "estimateshipping", "getestimateshipping", "shippingoptions",
            "opcsavebilling", "opcsaveshipping", "opcsaveshippingmethod", "opcsavepaymentmethod", "opcsavepaymentinfo",
            "opcconfirmorder", "opcloadstepafter", "opccompleteredirectionstep", "opcloadstep", "setproductdetailsbyattributes",
            "product", "products", "productlist", "category", "customerlist", "orderlist", "categorylist", "productlist",
            "getcategories", "gettopcategories", "attributechange", "uploadfileproductattribute", "updatewishlist", "addtowishlist",
            "wishlistadd", "removeitem", "addtocart", "deleteproduct", "selectproduct", "specs", "filter", "pagesize", "orderby",
            "viewmode", "sendwishlist", "emailwishlist", "emailafriend", "productemailafriend", "lastvisited", "rss", "sitemap",
            "taskscheduler", "scheduletask", "runtask", "keepalive", "checkout", "completed", "multiplesubmitform"
        };
        var segments = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (segments.Length == 0) return "/";
        var safe = segments.Select(s => known.Contains(s) ? s : s.All(char.IsDigit) ? "{n}" : "{segment}");
        return "/" + string.Join('/', safe);
    }

    // Static content served by the web server (images, scripts, styles, fonts, libraries): not an application backend effect.
    private static bool IsStaticAsset(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri)) return false;
        var first = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";
        return new[] { "images", "lib_npm", "lib", "js", "css", "themes", "icons", "favicon.ico", "fonts", "files" }.Contains(first, StringComparer.OrdinalIgnoreCase)
            || Regex.IsMatch(uri.AbsolutePath, @"\.(?:png|jpe?g|gif|svg|webp|ico|css|js|map|woff2?|ttf)$", RegexOptions.IgnoreCase);
    }
    // SHA-256 of the query-free path; dynamic route values never enter the report.
    private static string PathId(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri)) return "0000000000";
        return Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(uri.AbsolutePath))).ToLowerInvariant();
    }
    private static string SafeType(string? type) => type is not null && Regex.IsMatch(type, @"^[A-Za-z]{1,24}$") ? type : "Other";
    private static string SafeMethod(string method) => Regex.IsMatch(method, @"^[A-Z]{1,12}$") ? method : "OTHER";
    private static string? SafeLabel(string? value) => value is not null && Regex.IsMatch(value, @"^[A-Za-z0-9_.-]{1,40}$") ? value : null;
    private static int Clamp(int value, int min, int max) => Math.Clamp(value, min, max);
    private static string SafeOrigin(Uri uri) => $"{uri.Scheme}://{uri.Host}:{uri.Port}";
    private static string ExceptionKind(Exception exception) => exception.GetType().Name is { Length: > 0 } name ? name : "Error";

    private static string ResolveRelative(string basePath, string path) => Path.IsPathRooted(path) ? path : Path.Combine(Path.GetDirectoryName(Path.GetFullPath(basePath))!, path);

    private static Dictionary<string, string> LoadPrivateValues(string planFile, string? file)
    {
        if (string.IsNullOrWhiteSpace(file)) return new(StringComparer.Ordinal);
        var path = Path.GetFullPath(ResolveRelative(planFile, file));
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        if (doc.RootElement.ValueKind != JsonValueKind.Object) throw new InvalidOperationException("private_values_invalid");
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var property in doc.RootElement.EnumerateObject())
            if (property.Value.ValueKind == JsonValueKind.String)
                result[property.Name] = property.Value.GetString() ?? "";
        return result;
    }


    private static bool IsCase(string? id) => id is not null && Regex.IsMatch(id, @"^(BT|BT2)-[0-9]{3}$");
    private static object? Field(object instance, string name) => instance.GetType().GetField(name, Private)!.GetValue(instance);
    private void ProductButton(string name) => ((Button)_product!.FindName(name)).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
    private void ObserveTrace(object outcome) { lock (_outcomes) _outcomes.Add(JsonSerializer.SerializeToElement(outcome, outcome.GetType())); }
    private static async Task WaitAsync(Func<bool> test, int ms) {
        var timer = Stopwatch.StartNew(); while (!test()) { if (timer.ElapsedMilliseconds > ms) throw new TimeoutException(); await Task.Delay(50); }
    }
    private async Task ArmTraceAsync(Step step) {
        _traceArmed = false;
        _traceArmIdentity = null;
        if (_product is null || !IsCase(step.CaseId)) return;
        lock (_outcomes) _outcomeBefore = _outcomes.Count;
        _traceArmed = await TracePreparationTiming.ArmAsync(async () => {
          if (step.NavigationKind is "LINK_NAV" or "FORM_NATIVE" or "JS_LOCATION") {
            var method = _product.GetType().GetMethod("ArmNavigationAsync");
            if (method is null) throw new InvalidOperationException("native_navigation_mode_unavailable");
            await (Task)method.Invoke(_product, [step.NavigationKind])!;
          } else {
            var method = _product.GetType().GetMethod("ArmInteractionAsync");
            var arguments = Array.Empty<object>();
            if (method is null) {
                method = _product.GetType().GetMethod("ArmNextInteractionAsync", Private);
                arguments = [null!];
            }
            if (method is null) throw new InvalidOperationException("interaction_preparation_unavailable");
            await (Task)method.Invoke(_product, arguments)!;
          }
        }, () => (bool)(_controller!.GetType().GetProperty("IsArmed")!.GetValue(_controller) ?? false));
        if (_traceArmed && _controller is not null) {
            var authority = _controller.GetType().GetProperty("StreamingAuthority", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)?.GetValue(_controller);
            _traceArmIdentity = authority?.GetType().GetProperty("ArmId")?.GetValue(authority) as string;
        }
    }
    private static string? Code(JsonElement value, string key) {
        if (!value.TryGetProperty(key, out var p) || p.ValueKind != JsonValueKind.String) return null;
        var text = p.GetString(); return text is not null && Regex.IsMatch(text, @"^[A-Z0-9_.-]{1,160}$") ? text : null;
    }
    private Dictionary<string, object?> TraceSummary() {
        var result = new Dictionary<string, object?> { ["armed"] = _traceArmed, ["observed"] = false, ["expectedInteractionId"] = _traceArmIdentity };
        // Observation only: read the actual product adapter, never a locator or
        // a driver-issued proof. Project only its closed diagnostics/scalars.
        if (_product != null) {
            var source = Field(_product, "_uiSourceAuthority");
            var session = Field(_product, "_mvcSession");
            object? Read(object? owner, string name) => owner?.GetType().GetProperty(name, Private)?.GetValue(owner);
            string? Enum(object? value) => value is string code && Regex.IsMatch(code, @"^[A-Z0-9_]{1,160}$") ? code : null;
            var browser = Read(source, "MvcBrowserState");
            result["mvcDiagnostics"] = new {
                authority = "NONE", confirmedClaims = 0,
                sessionPresent = session != null, sessionCode = Enum(Read(session, "Diagnostic")),
                providerCode = Enum(Read(source, "Diagnostic")),
                browser = browser?.GetType().GetProperties().Where(p => p.PropertyType == typeof(bool) || p.PropertyType == typeof(int?))
                    .ToDictionary(p => p.Name, p => p.GetValue(browser))
            };
        }
        JsonElement? outcome; lock (_outcomes) outcome = _outcomes.Count > _outcomeBefore ? _outcomes[_outcomeBefore] : null;
        if (outcome is {} o) {
            result["observed"] = true; result["status"] = Code(o, "Status"); result["reason"] = Code(o, "Reason");
            foreach (var name in new[] { "Structural", "Execution", "TemplateOrigin", "DynamicAttribute", "DynamicDom", "NetworkCausality", "BrowserCdp", "NavigationCausality", "NavigationCdp", "LiveSource", "UiSource" }) {
                if (!o.TryGetProperty(name, out var v) || v.ValueKind != JsonValueKind.Object) continue;
                var fields = new Dictionary<string, object?>();
                if (name is "NavigationCausality" or "NavigationCdp") {
                    if (v.TryGetProperty("InteractionId", out var interaction) && interaction.ValueKind == JsonValueKind.String &&
                        Regex.IsMatch(interaction.GetString() ?? "", "^trace-arm-[a-f0-9]{32}$")) fields["interactionId"] = interaction.GetString();
                    if (v.TryGetProperty("DocumentGeneration", out var generation) && generation.ValueKind == JsonValueKind.String &&
                        Regex.IsMatch(generation.GetString() ?? "", "^[a-f0-9]{32}:[0-9]{1,10}$")) fields["documentGeneration"] = generation.GetString();
                }
                foreach (var key in new[] { "State", "Reason", "PrimaryStatus", "RuntimeRegistration", "RuntimeHandlerExecution", "JQueryDispatch", "ApplicationHandler", "SourceAuthority", "TemplateBinding", "AttributeProvenance", "Provenance", "AuthorityReason", "Gate" })
                    if (Code(v, key) is {} code) fields[key] = code;
                foreach (var key in new[] { "IsSynthetic", "IsProven", "IsSealed", "RootTrusted", "ConfirmedCount", "VerifiedCount", "BrowserRequestEvents", "SourceReads", "Confirmed" })
                    if (v.TryGetProperty(key, out var scalar) && scalar.ValueKind is JsonValueKind.True or JsonValueKind.False or JsonValueKind.Number) fields[key] = scalar.Clone();
                if (v.TryGetProperty("Reasons", out var reasons) && reasons.ValueKind == JsonValueKind.Array)
                    fields["reasons"] = reasons.EnumerateArray().Where(p => p.ValueKind == JsonValueKind.String && Regex.IsMatch(p.GetString() ?? "", @"^[A-Z0-9_.-]{1,160}$")).Select(p => p.GetString()).ToArray();
                if (name == "NetworkCausality" && v.TryGetProperty("Operations", out var ops) && ops.ValueKind == JsonValueKind.Array)
                    fields["operations"] = ops.EnumerateArray().Select(op => new { status = Code(op, "Status"), method = Code(op, "Method"), path = op.TryGetProperty("Path", out var p) ? SanitizePath(new Uri(_origin, p.GetString() ?? "/").AbsoluteUri) : null, pathId = op.TryGetProperty("Path", out var rawPath) ? PathId(new Uri(_origin, rawPath.GetString() ?? "/").AbsoluteUri) : null }).ToArray();
                if (name == "UiSource") foreach (var field in new[] { "Source", "Receipt" })
                    if (v.TryGetProperty(field, out var value)) fields[field] = value.Clone();
                if (name == "NavigationCausality" && v.TryGetProperty("Facts", out var facts) && facts.ValueKind == JsonValueKind.Array)
                    fields["facts"] = facts.EnumerateArray().Select(f => new {
                        factId = OpaqueFactId(f), status = Code(f, "Status"), kind = Code(f, "Kind"), method = Code(f, "Method"), inlineHandlerScript = OpaqueBrowserId(f, "InlineHandlerScript"),
                        path = f.TryGetProperty("Path", out var p) && p.ValueKind == JsonValueKind.String ? SanitizePath(new Uri(_origin, p.GetString()!).AbsoluteUri) : null,
                        pathId = f.TryGetProperty("Path", out var raw) && raw.ValueKind == JsonValueKind.String ? PathId(new Uri(_origin, raw.GetString()!).AbsoluteUri) : null }).ToArray();
                if (name == "NavigationCdp" && v.TryGetProperty("Verifications", out var checks) && checks.ValueKind == JsonValueKind.Array)
                    fields["verifications"] = checks.EnumerateArray().Select(f => new { factId = OpaqueFactId(f), status = Code(f, "Status"),
                        browserRequest = OpaqueBrowserId(f, "BrowserRequest"), browserFrame = OpaqueBrowserId(f, "BrowserFrame"), browserLoader = OpaqueBrowserId(f, "BrowserLoader"), browserScript = OpaqueBrowserId(f, "BrowserScript") }).ToArray();
                result[name] = fields;
            }
        }
        var text = new List<string>(); Collect((StackPanel)_product!.FindName("EvidencePanel"), text);
        var cards = new List<object>(); var levels = new HashSet<string> { "UI_ELEMENT", "UI_SOURCE", "HTTP", "CONTROLLER", "SERVICE", "REPOSITORY", "ENTITY", "TABLE" };
        for (var i = 0; i + 1 < text.Count; i++) if (levels.Contains(text[i]) && text[i + 1] is "CONFIRMED" or "UNVERIFIED" or "STOPPED")
            cards.Add(new { type = text[i], state = text[i + 1], http = text[i] == "HTTP" && i + 2 < text.Count ? SafeHttp(text[i + 2]) : null, pathId = text[i] == "HTTP" && i + 2 < text.Count ? SafeHttpPathId(text[i + 2]) : null });
        var controllerCards = new List<object>();
        ExtractEvidenceCards(((StackPanel)_product!.FindName("EvidencePanel")).Children.OfType<FrameworkElement>(), cards, controllerCards);
        result["cards"] = cards;
        result["controllerCards"] = outcome is null ? Array.Empty<object>() : controllerCards;
        if (outcome is null) result["cards"] = Array.Empty<object>();
        var status = ((TextBlock)_product.FindName("StatusLine")).Text;
        result["panelStopCodes"] = Regex.Matches(status + "\n" + string.Join("\n", text), @"(?:TRACE_STOPPED|UNVERIFIED) / ([A-Z0-9_.-]+)").Select(m => m.Groups[1].Value).Distinct().ToArray();
        result["panelLiveInteraction"] = Regex.Match(status, @"LIVE INTERACTION: (CONFIRMED|UNVERIFIED|UNKNOWN)").Groups[1].Value;
        result["panelRawInteraction"] = Regex.Match(status, @"RAW INTERACTION: (CONFIRMED|UNVERIFIED|UNKNOWN)").Groups[1].Value;
        return result;
    }
    internal static void ExtractEvidenceCards(IEnumerable<FrameworkElement> elements, List<object> cards, List<object>? controllerCards = null) {
        foreach (var element in elements) {
            if (element.Tag is not { } card) continue;
            var cardType = card.GetType();
            var cardKind = (cardType.GetProperty("Type", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase)?.GetValue(card) as string)
                ?? (card is JsonElement cje && cje.TryGetProperty("type", out var tp) ? tp.GetString() : null);
            var cardState = (cardType.GetProperty("State", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase)?.GetValue(card) as string)
                ?? (card is JsonElement sje && sje.TryGetProperty("state", out var sp) ? sp.GetString() : null);

            if (cardKind == "UI_SOURCE" && cardState == "CONFIRMED") {
                if (((cardType.GetProperty("Source", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase)?.GetValue(card) as JsonElement?)
                    ?? (card is JsonElement je && je.TryGetProperty("source", out var sProp) ? sProp : (JsonElement?)null)) is { } source) {
                    cards.RemoveAll(item => (item.GetType().GetProperty("type", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase)?.GetValue(item) as string
                        ?? (item is IDictionary<string, object?> d && d.TryGetValue("type", out var dt) ? dt as string : null)) == "UI_SOURCE");
                    var fields = new Dictionary<string, object?> { ["type"] = "UI_SOURCE", ["state"] = "CONFIRMED" };
                    foreach (var key in new[] { "repoId", "file", "line", "column", "endLine", "endColumn", "sourceSha256", "snapshotSha256", "subject", "interactionId", "documentGeneration", "scope" })
                        if (source.TryGetProperty(key, out var value)) fields[key] = value.Clone();
                    cards.Add(fields);
                }
            } else if (cardKind == "CONTROLLER" && cardState == "CONFIRMED") {
                cards.RemoveAll(item => (item.GetType().GetProperty("type", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase)?.GetValue(item) as string
                    ?? (item is IDictionary<string, object?> d && d.TryGetValue("type", out var dt) ? dt as string : null)) == "CONTROLLER");
                var fields = new Dictionary<string, object?> { ["type"] = "CONTROLLER", ["state"] = "CONFIRMED" };
                JsonElement? controllerElement = null;
                var ctrlProp = cardType.GetProperty("Controller", BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase);
                if (ctrlProp is not null) {
                    var val = ctrlProp.GetValue(card);
                    if (val is JsonElement je && je.ValueKind == JsonValueKind.Object) {
                        controllerElement = je;
                    } else if (val is not null and not string) {
                        try {
                            var serialized = JsonSerializer.SerializeToElement(val);
                            if (serialized.ValueKind == JsonValueKind.Object) controllerElement = serialized;
                        } catch { }
                    }
                } else if (card is JsonElement ctrlJe && (ctrlJe.TryGetProperty("controller", out var cp) || ctrlJe.TryGetProperty("Controller", out cp)) && cp.ValueKind == JsonValueKind.Object) {
                    controllerElement = cp;
                } else if (card is IDictionary<string, object?> dict && (dict.TryGetValue("controller", out var dVal) || dict.TryGetValue("Controller", out dVal))) {
                    if (dVal is JsonElement dje && dje.ValueKind == JsonValueKind.Object) {
                        controllerElement = dje;
                    } else if (dVal is not null and not string) {
                        try {
                            var serialized = JsonSerializer.SerializeToElement(dVal);
                            if (serialized.ValueKind == JsonValueKind.Object) controllerElement = serialized;
                        } catch { }
                    }
                }

                foreach (var key in new[] { "role", "controller", "action", "httpMethod", "file" }) {
                    if (controllerElement is { } ce && ce.TryGetProperty(key, out var prop) && prop.ValueKind != JsonValueKind.Null && prop.ValueKind != JsonValueKind.Undefined) {
                        fields[key] = prop.ValueKind switch {
                            JsonValueKind.String => prop.GetString(),
                            JsonValueKind.Number when prop.TryGetInt32(out var num) => num,
                            JsonValueKind.True => true,
                            JsonValueKind.False => false,
                            _ => prop.Clone()
                        };
                    } else {
                        fields[key] = null;
                    }
                }
                cards.Add(fields);
                if (fields["role"] is string role && role == "WEB") {
                    // Reuse the exact Tag identity already extracted above. S2 exports
                    // strings only; missing or non-string identity fields stay null.
                    var identity = fields.Where(field => field.Key is not ("type" or "state"))
                        .ToDictionary(field => field.Key, field => field.Value as string);
                    controllerCards?.Add(new { type = "CONTROLLER", state = "CONFIRMED", controller = identity });
                }
            }
        }
    }
    private static string? OpaqueFactId(JsonElement value) {
        if (!value.TryGetProperty("FactId", out var id) || id.ValueKind != JsonValueKind.String) return null;
        var text = id.GetString();
        return text is not null && Regex.IsMatch(text, @"^trace-arm-[a-f0-9]{32}:[0-9]{1,4}$") ? text : null;
    }
    private static string? OpaqueBrowserId(JsonElement value, string key) {
        if (!value.TryGetProperty(key, out var id) || id.ValueKind != JsonValueKind.String) return null;
        var text = id.GetString();
        return text is not null && Regex.IsMatch(text, "^[a-f0-9]{32}$") ? text : null;
    }
    // Independent oracle: only opaque script identity and stack shape survive.
    // No source text, stack name, URL, query or argument is retained.
    private static string? IndependentScript(JsonElement value) {
        if (!value.TryGetProperty("initiator", out var initiator) || !initiator.TryGetProperty("stack", out var stack) ||
            stack.ValueKind != JsonValueKind.Object || !stack.TryGetProperty("callFrames", out var frames) ||
            frames.ValueKind != JsonValueKind.Array || frames.GetArrayLength() != 1 || stack.TryGetProperty("parent", out _) || stack.TryGetProperty("parentId", out _)) return null;
        return BrowserId(frames[0], "scriptId", "script");
    }
    private static string? BrowserId(JsonElement value, string key, string kind) {
        if (!value.TryGetProperty(key, out var id) || id.ValueKind != JsonValueKind.String || string.IsNullOrEmpty(id.GetString())) return null;
        return Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes("nav-" + kind + "\0" + id.GetString())))[..32];
    }
    private string? SafeHttp(string text) {
        var m = Regex.Match(text, @"\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (/[^\s?]+)");
        return m.Success ? m.Groups[1].Value + " " + SanitizePath(new Uri(_origin, m.Groups[2].Value).AbsoluteUri) : null;
    }
    private string? SafeHttpPathId(string text) {
        var m = Regex.Match(text, @"\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (/[^\s?]+)");
        return m.Success ? PathId(new Uri(_origin, m.Groups[2].Value).AbsoluteUri) : null;
    }
    private static void Collect(DependencyObject element, List<string> result) {
        if (element is TextBlock text) result.Add(text.Text);
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(element); i++) Collect(VisualTreeHelper.GetChild(element, i), result);
    }
    private CoreWebView2DevToolsProtocolEventReceiver? _uiReceiver;
    private EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs>? _uiHandler;
    private CoreWebView2DevToolsProtocolEventReceiver? _navReceiver;
    private EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs>? _navHandler;
    private int _uiContext;
    private bool _uiValid;
    private int _trustedClicks;
    private int _syntheticClicks;
    private string? _mainFrameId;
    private readonly Dictionary<int, NativeSubmitRecord> _nativeSubmits = [];
    private readonly List<NativeNavigationReason> _navigationReasons = [];

    private string PathIdFromAction(string actionUrl) {
        var target = Uri.TryCreate(actionUrl, UriKind.Absolute, out var absolute) ? absolute : new Uri(_origin, actionUrl);
        return Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(target.AbsolutePath))).ToLowerInvariant();
    }

    private async Task BeginUiObservationAsync() {
        _uiValid = false; _trustedClicks = 0; _syntheticClicks = 0;
        lock (_nativeSubmits) _nativeSubmits.Clear();
        lock (_navigationReasons) _navigationReasons.Clear();
        try {
            using var frames = JsonDocument.Parse(await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}"));
            _mainFrameId = frames.RootElement.GetProperty("frameTree").GetProperty("frame").GetProperty("id").GetString();
            using var world = JsonDocument.Parse(await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Page.createIsolatedWorld", JsonSerializer.Serialize(new { frameId = _mainFrameId, worldName = "trace-e1-independent-input" })));
            _uiContext = world.RootElement.GetProperty("executionContextId").GetInt32();
            try { await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Page.enable", "{}"); } catch { }
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.addBinding", JsonSerializer.Serialize(new { name = "__e1NativeClick", executionContextId = _uiContext }));
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.addBinding", JsonSerializer.Serialize(new { name = "__e1NativeSubmit", executionContextId = _uiContext }));
            _uiReceiver = _web.CoreWebView2.GetDevToolsProtocolEventReceiver("Runtime.bindingCalled");
            _uiHandler = (_, args) => { try {
                using var ev = JsonDocument.Parse(args.ParameterObjectAsJson); var e = ev.RootElement;
                if (e.GetProperty("executionContextId").GetInt32() != _uiContext) return;
                var bindingName = e.GetProperty("name").GetString();
                if (bindingName == "__e1NativeClick") {
                    using var payload = JsonDocument.Parse(e.GetProperty("payload").GetString()!);
                    if (payload.RootElement.GetProperty("trusted").GetBoolean()) _trustedClicks++; else _syntheticClicks++;
                } else if (bindingName == "__e1NativeSubmit") {
                    using var payload = JsonDocument.Parse(e.GetProperty("payload").GetString()!);
                    var p = payload.RootElement;
                    var id = p.GetProperty("id").GetInt32();
                    var trusted = p.GetProperty("trusted").GetBoolean();
                    var submitterIsClickTarget = p.GetProperty("submitterIsClickTarget").GetBoolean();
                    var inDefaultActionWindow = p.GetProperty("inDefaultActionWindow").GetBoolean();
                    var defaultPrevented = p.GetProperty("defaultPrevented").GetBoolean();
                    var method = SafeMethod(p.GetProperty("method").GetString() ?? "OTHER");
                    var actionUrl = p.GetProperty("actionUrl").GetString() ?? "";
                    var via = p.TryGetProperty("via", out var viaProp) && viaProp.ValueKind == JsonValueKind.String ? viaProp.GetString() : null;
                    lock (_nativeSubmits) {
                        if (_nativeSubmits.TryGetValue(id, out var existing)) {
                            existing.DefaultPrevented = existing.DefaultPrevented || defaultPrevented;
                            if (existing.Via is null && via is not null) existing.Via = via;
                        } else {
                            _nativeSubmits[id] = new NativeSubmitRecord {
                                Trusted = trusted,
                                SubmitterIsClickTarget = submitterIsClickTarget,
                                InDefaultActionWindow = inDefaultActionWindow,
                                DefaultPrevented = defaultPrevented,
                                Method = method,
                                PathId = PathIdFromAction(actionUrl),
                                Via = via
                            };
                        }
                    }
                }
            } catch { _uiValid = false; } };
            _uiReceiver.DevToolsProtocolEventReceived += _uiHandler;

            _navReceiver = _web.CoreWebView2.GetDevToolsProtocolEventReceiver("Page.frameRequestedNavigation");
            _navHandler = (_, args) => { try {
                using var ev = JsonDocument.Parse(args.ParameterObjectAsJson); var e = ev.RootElement;
                var frameId = e.TryGetProperty("frameId", out var f) && f.ValueKind == JsonValueKind.String ? f.GetString() : null;
                var reason = e.TryGetProperty("reason", out var r) && r.ValueKind == JsonValueKind.String ? r.GetString() ?? "" : "";
                var isMainFrame = !string.IsNullOrEmpty(frameId) && frameId == _mainFrameId;
                lock (_navigationReasons) {
                    if (_navigationReasons.Count < 50) {
                        _navigationReasons.Add(new NativeNavigationReason {
                            Reason = reason,
                            FrameId = frameId,
                            IsMainFrame = isMainFrame
                        });
                    }
                }
            } catch { _uiValid = false; } };
            _navReceiver.DevToolsProtocolEventReceived += _navHandler;

            var expression = @"globalThis.__e1Remove?.(); (()=>{
let lastTrustedClickTarget = null;
let lastTrustedEnterTarget = null;
let inDefaultActionWindow = false;
let submitSeq = 0;
const isFormField = el => {
  if (!el || typeof el !== 'object') return false;
  try {
    if ('form' in el && el.form) return true;
    const tag = (el.tagName || '').toUpperCase();
    if (['INPUT','BUTTON','SELECT','TEXTAREA'].includes(tag)) return true;
    if (el.closest && el.closest('form')) return true;
  } catch {}
  return false;
};
const onClickCapture = e => {
  try {
    if (e.isTrusted) lastTrustedClickTarget = e.target;
    __e1NativeClick(JSON.stringify({ trusted: Boolean(e.isTrusted) }));
  } catch {}
};
const onClickBubble = e => {
  try {
    if (e.isTrusted && e.target === lastTrustedClickTarget) {
      inDefaultActionWindow = true;
      queueMicrotask(() => { inDefaultActionWindow = false; });
    }
  } catch {}
};
const onKeyCapture = e => {
  try {
    if (e.isTrusted && e.key === 'Enter' && isFormField(e.target)) lastTrustedEnterTarget = e.target;
  } catch {}
};
const onKeyBubble = e => {
  try {
    if (e.isTrusted && e.key === 'Enter') {
      inDefaultActionWindow = true;
      queueMicrotask(() => { inDefaultActionWindow = false; });
    }
  } catch {}
};
const pendingSubmits = new Map();
const onSubmitCapture = e => {
  try {
    const wasInWindow = inDefaultActionWindow;
    inDefaultActionWindow = false;
    const form = e.target;
    const submitter = e.submitter;
    const clickMatch = Boolean(lastTrustedClickTarget && (submitter === lastTrustedClickTarget || submitter?.contains?.(lastTrustedClickTarget)));
    const keyMatch = Boolean(lastTrustedEnterTarget && (form?.contains?.(lastTrustedEnterTarget) || lastTrustedEnterTarget.form === form));
    const submitterIsClickTarget = clickMatch || keyMatch;
    let via = null;
    if (clickMatch && !keyMatch) via = 'click';
    else if (keyMatch && !clickMatch) via = 'enter';
    const rawMethod = submitter?.formMethod || form?.method || 'GET';
    const method = (typeof rawMethod === 'string' ? rawMethod : 'GET').toUpperCase();
    const rawAction = submitter?.formAction || form?.action || window.location.href;
    let actionUrl = '';
    try { actionUrl = new URL(rawAction, window.location.href).href; } catch { actionUrl = window.location.href; }
    const seq = ++submitSeq;
    const rec = {
      id: seq,
      trusted: Boolean(e.isTrusted),
      submitterIsClickTarget,
      inDefaultActionWindow: wasInWindow,
      defaultPrevented: Boolean(e.defaultPrevented),
      method,
      actionUrl,
      via
    };
    pendingSubmits.set(e, rec);
    setTimeout(() => {
      try {
        const r = pendingSubmits.get(e);
        if (r) {
          r.defaultPrevented = r.defaultPrevented || Boolean(e.defaultPrevented);
          pendingSubmits.delete(e);
          __e1NativeSubmit(JSON.stringify(r));
        }
      } catch {}
    }, 0);
  } catch {}
};
const onSubmitBubble = e => {
  try {
    const r = pendingSubmits.get(e);
    if (r) {
      r.defaultPrevented = r.defaultPrevented || Boolean(e.defaultPrevented);
      __e1NativeSubmit(JSON.stringify(r));
    }
  } catch {}
};
window.addEventListener('click', onClickCapture, true);
window.addEventListener('click', onClickBubble, false);
window.addEventListener('keydown', onKeyCapture, true);
window.addEventListener('keydown', onKeyBubble, false);
window.addEventListener('submit', onSubmitCapture, true);
window.addEventListener('submit', onSubmitBubble, false);
globalThis.__e1Remove = () => {
  try {
    window.removeEventListener('click', onClickCapture, true);
    window.removeEventListener('click', onClickBubble, false);
    window.removeEventListener('keydown', onKeyCapture, true);
    window.removeEventListener('keydown', onKeyBubble, false);
    window.removeEventListener('submit', onSubmitCapture, true);
    window.removeEventListener('submit', onSubmitBubble, false);
  } catch {}
};
})()";

            using var evaluation = JsonDocument.Parse(await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", JsonSerializer.Serialize(new { expression, contextId = _uiContext })));
            if (evaluation.RootElement.TryGetProperty("exceptionDetails", out _)) throw new InvalidOperationException("UI_OBSERVER_EVALUATION_FAILED");
            _uiValid = true;
        } catch { _uiValid = false; }
    }
    private async Task EndUiObservationAsync(StepResult result) {
        result.ClickObservationValid = _uiValid;
        result.ObservedTrustedClicks = _trustedClicks;
        result.ObservedSyntheticClicks = _syntheticClicks;
        lock (_nativeSubmits) lock (_navigationReasons) {
            result.NativeSubmit = new NativeSubmitObservation {
                Valid = _uiValid,
                Records = [.. _nativeSubmits.Values],
                NavigationReasons = [.. _navigationReasons]
            };
        }
        if (_uiReceiver is not null && _uiHandler is not null) {
            _uiReceiver.DevToolsProtocolEventReceived -= _uiHandler;
            _uiReceiver = null; _uiHandler = null;
        }
        if (_navReceiver is not null && _navHandler is not null) {
            _navReceiver.DevToolsProtocolEventReceived -= _navHandler;
            _navReceiver = null; _navHandler = null;
        }
        try { await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", JsonSerializer.Serialize(new { expression = "globalThis.__e1Remove?.()", contextId = _uiContext })); } catch { }
        try { await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.removeBinding", "{\"name\":\"__e1NativeClick\"}"); } catch { }
        try { await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.removeBinding", "{\"name\":\"__e1NativeSubmit\"}"); } catch { }
        if (!_plan.UseTrace) {
            try { await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Page.disable", "{}"); } catch { }
        }
        _uiValid = false;
        _trustedClicks = 0;
        _syntheticClicks = 0;
        lock (_nativeSubmits) _nativeSubmits.Clear();
        lock (_navigationReasons) _navigationReasons.Clear();
    }

    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };
}

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length != 1)
        {
            Environment.ExitCode = 2;
            return;
        }
        try
        {
            var planFile = Path.GetFullPath(args[0]);
            var plan = JsonSerializer.Deserialize<Plan>(File.ReadAllText(planFile), new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
                       ?? throw new InvalidOperationException("plan_invalid");
            if (string.IsNullOrWhiteSpace(plan.ReportPath)) throw new InvalidOperationException("report_path_required");
            Application app;
            if (plan.UseTrace) { var productApp = new Trace.Browser.App { ShutdownMode = ShutdownMode.OnExplicitShutdown }; productApp.InitializeComponent(); app = productApp; }
            else app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
            var window = new ObserverWindow(planFile, plan);
            window.Closed += (_, _) => app.Shutdown();
            app.Run(window);
            Environment.ExitCode = window.ExitCode;
        }
        catch
        {
            Environment.ExitCode = 1;
        }
    }
}
