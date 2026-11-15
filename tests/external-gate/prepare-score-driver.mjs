// One-time source reuse from the independent observer; product files are read only.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
let s = readFileSync('tests/external-gate/observer/Driver.cs', 'utf8').replaceAll('\r\n', '\n');
s = s.replace('using System.Windows;', 'using System.Windows;\nusing System.Reflection;\nusing System.Windows.Controls;\nusing System.Windows.Media;');
s = s.replace('public string Origin { get; set; } = "";', 'public bool UseTrace { get; set; }\n    public string Origin { get; set; } = "";');
s = s.replace('public List<string> Infrastructure { get; set; } = [];', 'public Dictionary<string, object?>? Trace { get; set; }\n    public bool ClickObservationValid { get; set; }\n    public int ObservedTrustedClicks { get; set; }\n    public int ObservedSyntheticClicks { get; set; }\n    public long ObservationWindowMs { get; set; }\n    public List<string> Infrastructure { get; set; } = [];');
s = s.replace('private readonly WebView2 _web = new();', `private readonly WebView2 _web = new();
    private readonly Window? _product;
    private readonly IDisposable? _productProfile;
    private readonly List<JsonElement> _outcomes = [];
    private object? _controller;
    private const BindingFlags Private = BindingFlags.Instance | BindingFlags.NonPublic;
    private int _outcomeBefore;
    private bool _traceArmed;`);
s = s.replace('Content = _web;', `if (plan.UseTrace) {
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
        } else Content = _web;`);
s = s.replace('var environment = await CoreWebView2Environment.CreateAsync(null, profile);\n            await _web.EnsureCoreWebView2Async(environment);', `if (_product is not null) {
                _product.Show();
                await WaitAsync(() => Field(_product, "_interaction") is not null, 60000);
                _controller = Field(_product, "_interaction")!;
                var completed = _controller.GetType().GetEvent("Completed")!;
                var callback = Delegate.CreateDelegate(completed.EventHandlerType!, this, GetType().GetMethod(nameof(ObserveTrace), Private)!);
                completed.AddEventHandler(_controller, callback);
                ((PasswordBox)_product.FindName("TokenBox")).Password = Console.ReadLine() ?? throw new InvalidOperationException("SESSION_MISSING");
                ProductButton("UnlockButton");
                await WaitAsync(() => (bool)(Field(_product, "_ready") ?? false), 120000);
                await Task.Delay(1000);
            } else {
                var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                await _web.EnsureCoreWebView2Async(environment);
            }`);
s = s.replace('            _web.CoreWebView2.NavigationStarting +=', `            _web.CoreWebView2.Settings.AreDefaultScriptDialogsEnabled = false;
            _web.CoreWebView2.ScriptDialogOpening += (_, args) => args.Accept();
            _web.CoreWebView2.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            _web.CoreWebView2.WebResourceRequested += (_, args) => {
                if (Uri.TryCreate(args.Request.Uri, UriKind.Absolute, out var resource) && resource.Scheme is "http" or "https" && !IsSameOrigin(args.Request.Uri))
                    args.Response = _web.CoreWebView2.Environment.CreateWebResourceResponse(new MemoryStream(), 403, "E1_LOCAL_ONLY", "");
            };
            _web.CoreWebView2.NavigationStarting +=`);
s = s.replace('var uriText = req.GetProperty("url").GetString() ?? "";', 'var uriText = req.GetProperty("url").GetString() ?? "";\n                if (!IsSameOrigin(uriText)) return;');
s = s.replace('catch { }\n        };\n        EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> failureHandler', 'catch { lock (failures) failures["NETWORK_PARSE"] = failures.GetValueOrDefault("NETWORK_PARSE") + 1; }\n        };\n        EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> failureHandler');
s = s.replace('if (networkEnabled)', 'if (networkEnabled && !_plan.UseTrace)');
s = s.replace('var networkEnabled = false;', 'var networkEnabled = false;\n        var observationTimer = new Stopwatch();');
s = s.replace('networkEnabled = true;', 'networkEnabled = true;\n            observationTimer.Start();');
s = s.replace('if (networkEnabled && !_plan.UseTrace)', 'observationTimer.Stop();\n            result.ObservationWindowMs = observationTimer.ElapsedMilliseconds;\n            if (networkEnabled && !_plan.UseTrace)');
s = s.replace('Stable 10-hex identity of the raw query-free path: lets a reviewer match a request to a known route without publishing the path.', 'SHA-256 of the query-free path; dynamic route values never enter the report.');
s = s.replace('uri.AbsolutePath.ToLowerInvariant()', 'uri.AbsolutePath');
s = s.replace(')[..10].ToLowerInvariant()', ').ToLowerInvariant()');
s = s.replace('await RunStepAsync(step, result);', 'await RunStepAsync(step, result).WaitAsync(TimeSpan.FromMilliseconds(step.TimeoutMs ?? _plan.DefaultTimeoutMs));');
s = s.replace('await _web.CoreWebView2.ExecuteScriptAsync(Substitute(step.Script ?? ""));', 'await _web.CoreWebView2.ExecuteScriptAsync(Substitute(step.Script ?? ""));\n                await Task.Delay(Clamp(step.SettleMs ?? 0, 0, 15000));');
s = s.replace('var payload = JsonSerializer.Serialize(new { text = Substitute(step.Value ?? "") });', `await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", JsonSerializer.Serialize(new { type = "rawKeyDown", key = "a", code = "KeyA", modifiers = 2, windowsVirtualKeyCode = 65 }));
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", JsonSerializer.Serialize(new { type = "keyUp", key = "a", code = "KeyA", modifiers = 2, windowsVirtualKeyCode = 65 }));
            var payload = JsonSerializer.Serialize(new { text = Substitute(step.Value ?? "") });`);
s = s.replace('result.Path = CurrentPath();', `if (_product is not null && IsCase(step.CaseId) && step.Type is "click" or "type" or "key") {
                    if (_traceArmed) {
                        try { await WaitAsync(() => { lock (_outcomes) return _outcomes.Count > _outcomeBefore && !((TextBlock)_product.FindName("StatusLine")).Text.StartsWith("Kanit sorgulaniyor"); }, step.Type == "key" ? 35000 : 20000); } catch (TimeoutException) { }
                    }
                    await Task.Delay(400);
                    result.Trace = result.Status == "executed" ? TraceSummary() : new Dictionary<string, object?> { ["armed"] = false, ["observed"] = false };
                    if (_controller is not null && (bool)(_controller.GetType().GetProperty("IsArmed")!.GetValue(_controller) ?? false))
                        _controller.GetType().GetMethod("Disarm")!.Invoke(_controller, [true]);
                }
                await EndUiObservationAsync(result);
                result.Path = CurrentPath();
                Console.WriteLine("E1_STEP " + (step.CaseId ?? "SETUP") + " " + step.Type + " " + result.Status);`);
s = s.replace('Close();', '_product?.Close();\n            _productProfile?.Dispose();\n            Close();');
s = s.replace('var beforeNav = Volatile.Read(ref _navigationStarts);', 'await BeginUiObservationAsync();\n        await ArmTraceAsync(step);\n        var beforeNav = Volatile.Read(ref _navigationStarts);');
// Keyboard and typing also pass through RunClickAsync in the reused observer.
s = s.replace('var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };', `Application app;
            if (plan.UseTrace) { var productApp = new Trace.Browser.App { ShutdownMode = ShutdownMode.OnExplicitShutdown }; productApp.InitializeComponent(); app = productApp; }
            else app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };`);
s = s.replace('app.Run(window);', 'window.Closed += (_, _) => app.Shutdown();\n            app.Run(window);');
const methods = `
    private static bool IsCase(string? id) => id is not null && Regex.IsMatch(id, @"^(G[0-9]{2}|A[0-9]{2})$");
    private static object? Field(object instance, string name) => instance.GetType().GetField(name, Private)!.GetValue(instance);
    private void ProductButton(string name) => ((Button)_product!.FindName(name)).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
    private void ObserveTrace(object outcome) { lock (_outcomes) _outcomes.Add(JsonSerializer.SerializeToElement(outcome, outcome.GetType())); }
    private static async Task WaitAsync(Func<bool> test, int ms) {
        var timer = Stopwatch.StartNew(); while (!test()) { if (timer.ElapsedMilliseconds > ms) throw new TimeoutException(); await Task.Delay(50); }
    }
    private async Task ArmTraceAsync(Step step) {
        _traceArmed = false;
        if (_product is null || !IsCase(step.CaseId)) return;
        lock (_outcomes) _outcomeBefore = _outcomes.Count;
        ProductButton("NextInteractionButton");
        try { await WaitAsync(() => (bool)(_controller!.GetType().GetProperty("IsArmed")!.GetValue(_controller) ?? false), 20000); _traceArmed = true; }
        catch (TimeoutException) { }
    }
    private static string? Code(JsonElement value, string key) {
        if (!value.TryGetProperty(key, out var p) || p.ValueKind != JsonValueKind.String) return null;
        var text = p.GetString(); return text is not null && Regex.IsMatch(text, @"^[A-Z0-9_.-]{1,160}$") ? text : null;
    }
    private Dictionary<string, object?> TraceSummary() {
        var result = new Dictionary<string, object?> { ["armed"] = _traceArmed, ["observed"] = false };
        JsonElement? outcome; lock (_outcomes) outcome = _outcomes.Count > _outcomeBefore ? _outcomes[_outcomeBefore] : null;
        if (outcome is {} o) {
            result["observed"] = true; result["status"] = Code(o, "Status"); result["reason"] = Code(o, "Reason");
            foreach (var name in new[] { "Structural", "Execution", "TemplateOrigin", "DynamicAttribute", "DynamicDom", "NetworkCausality", "BrowserCdp", "LiveSource" }) {
                if (!o.TryGetProperty(name, out var v) || v.ValueKind != JsonValueKind.Object) continue;
                var fields = new Dictionary<string, object?>();
                foreach (var key in new[] { "State", "Reason", "PrimaryStatus", "RuntimeRegistration", "RuntimeHandlerExecution", "JQueryDispatch", "ApplicationHandler", "SourceAuthority", "TemplateBinding", "AttributeProvenance", "Provenance", "AuthorityReason" })
                    if (Code(v, key) is {} code) fields[key] = code;
                foreach (var key in new[] { "IsSynthetic", "IsProven", "IsSealed", "ConfirmedCount", "VerifiedCount", "BrowserRequestEvents", "SourceReads" })
                    if (v.TryGetProperty(key, out var scalar) && scalar.ValueKind is JsonValueKind.True or JsonValueKind.False or JsonValueKind.Number) fields[key] = scalar.Clone();
                if (v.TryGetProperty("Reasons", out var reasons) && reasons.ValueKind == JsonValueKind.Array)
                    fields["reasons"] = reasons.EnumerateArray().Where(p => p.ValueKind == JsonValueKind.String && Regex.IsMatch(p.GetString() ?? "", @"^[A-Z0-9_.-]{1,160}$")).Select(p => p.GetString()).ToArray();
                if (name == "NetworkCausality" && v.TryGetProperty("Operations", out var ops) && ops.ValueKind == JsonValueKind.Array)
                    fields["operations"] = ops.EnumerateArray().Select(op => new { status = Code(op, "Status"), method = Code(op, "Method"), path = op.TryGetProperty("Path", out var p) ? SanitizePath(new Uri(_origin, p.GetString() ?? "/").AbsoluteUri) : null, pathId = op.TryGetProperty("Path", out var rawPath) ? PathId(new Uri(_origin, rawPath.GetString() ?? "/").AbsoluteUri) : null }).ToArray();
                result[name] = fields;
            }
        }
        var text = new List<string>(); Collect((StackPanel)_product!.FindName("EvidencePanel"), text);
        var cards = new List<object>(); var levels = new HashSet<string> { "UI_ELEMENT", "UI_SOURCE", "HTTP", "CONTROLLER", "SERVICE", "REPOSITORY", "ENTITY", "TABLE" };
        for (var i = 0; i + 1 < text.Count; i++) if (levels.Contains(text[i]) && text[i + 1] is "CONFIRMED" or "UNVERIFIED" or "STOPPED")
            cards.Add(new { type = text[i], state = text[i + 1], http = text[i] == "HTTP" && i + 2 < text.Count ? SafeHttp(text[i + 2]) : null, pathId = text[i] == "HTTP" && i + 2 < text.Count ? SafeHttpPathId(text[i + 2]) : null });
        result["cards"] = cards;
        if (outcome is null) result["cards"] = Array.Empty<object>();
        var status = ((TextBlock)_product.FindName("StatusLine")).Text;
        result["panelStopCodes"] = Regex.Matches(status + "\\n" + string.Join("\\n", text), @"(?:TRACE_STOPPED|UNVERIFIED) / ([A-Z0-9_.-]+)").Select(m => m.Groups[1].Value).Distinct().ToArray();
        result["panelLiveInteraction"] = Regex.Match(status, @"LIVE INTERACTION: (CONFIRMED|UNVERIFIED|UNKNOWN)").Groups[1].Value;
        result["panelRawInteraction"] = Regex.Match(status, @"RAW INTERACTION: (CONFIRMED|UNVERIFIED|UNKNOWN)").Groups[1].Value;
        return result;
    }
    private string? SafeHttp(string text) {
        var m = Regex.Match(text, @"\\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (/[^\\s?]+)");
        return m.Success ? m.Groups[1].Value + " " + SanitizePath(new Uri(_origin, m.Groups[2].Value).AbsoluteUri) : null;
    }
    private string? SafeHttpPathId(string text) {
        var m = Regex.Match(text, @"\\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (/[^\\s?]+)");
        return m.Success ? PathId(new Uri(_origin, m.Groups[2].Value).AbsoluteUri) : null;
    }
    private static void Collect(DependencyObject element, List<string> result) {
        if (element is TextBlock text) result.Add(text.Text);
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(element); i++) Collect(VisualTreeHelper.GetChild(element, i), result);
    }
    private CoreWebView2DevToolsProtocolEventReceiver? _uiReceiver;
    private EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs>? _uiHandler;
    private int _uiContext;
    private bool _uiValid;
    private int _trustedClicks;
    private int _syntheticClicks;
    private async Task BeginUiObservationAsync() {
        _uiValid = false; _trustedClicks = 0; _syntheticClicks = 0;
        try {
            using var frames = JsonDocument.Parse(await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}"));
            var frame = frames.RootElement.GetProperty("frameTree").GetProperty("frame").GetProperty("id").GetString();
            using var world = JsonDocument.Parse(await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Page.createIsolatedWorld", JsonSerializer.Serialize(new { frameId = frame, worldName = "trace-e1-independent-input" })));
            _uiContext = world.RootElement.GetProperty("executionContextId").GetInt32();
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.addBinding", JsonSerializer.Serialize(new { name = "__e1NativeClick", executionContextId = _uiContext }));
            _uiReceiver = _web.CoreWebView2.GetDevToolsProtocolEventReceiver("Runtime.bindingCalled");
            _uiHandler = (_, args) => { try {
                using var ev = JsonDocument.Parse(args.ParameterObjectAsJson); var e = ev.RootElement;
                if (e.GetProperty("name").GetString() != "__e1NativeClick" || e.GetProperty("executionContextId").GetInt32() != _uiContext) return;
                using var payload = JsonDocument.Parse(e.GetProperty("payload").GetString()!);
                if (payload.RootElement.GetProperty("trusted").GetBoolean()) _trustedClicks++; else _syntheticClicks++;
            } catch { _uiValid = false; } };
            _uiReceiver.DevToolsProtocolEventReceived += _uiHandler;
            var expression = "globalThis.__e1Remove?.(); (()=>{const f=e=>__e1NativeClick(JSON.stringify({trusted:e.isTrusted}));addEventListener('click',f,true);globalThis.__e1Remove=()=>removeEventListener('click',f,true);})()";
            using var evaluation = JsonDocument.Parse(await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", JsonSerializer.Serialize(new { expression, contextId = _uiContext })));
            if (evaluation.RootElement.TryGetProperty("exceptionDetails", out _)) throw new InvalidOperationException("UI_OBSERVER_EVALUATION_FAILED");
            _uiValid = true;
        } catch { _uiValid = false; }
    }
    private async Task EndUiObservationAsync(StepResult result) {
        if (_uiReceiver is null || _uiHandler is null) return;
        result.ClickObservationValid = _uiValid; result.ObservedTrustedClicks = _trustedClicks; result.ObservedSyntheticClicks = _syntheticClicks;
        _uiReceiver.DevToolsProtocolEventReceived -= _uiHandler; _uiReceiver = null; _uiHandler = null;
        try { await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", JsonSerializer.Serialize(new { expression = "globalThis.__e1Remove?.()", contextId = _uiContext })); } catch { }
        try { await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.removeBinding", "{\\"name\\":\\"__e1NativeClick\\"}"); } catch { }
    }
`;
s = s.replace('    private static readonly JsonSerializerOptions JsonOptions', methods + '\n    private static readonly JsonSerializerOptions JsonOptions');
mkdirSync('tests/external-gate/score-driver', { recursive: true });
writeFileSync('tests/external-gate/score-driver/Driver.cs', s);
