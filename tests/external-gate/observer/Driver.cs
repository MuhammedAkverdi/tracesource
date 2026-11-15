using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using System.Windows;

namespace TraceExternalObserver;

internal sealed class Plan
{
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
    public int? TimeoutMs { get; set; }
}

internal sealed class RunReport
{
    public string Observer { get; set; } = "native-webview2-observer/1";
    public string Origin { get; set; } = "";
    public DateTimeOffset StartedUtc { get; set; } = DateTimeOffset.UtcNow;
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
    public List<string> Infrastructure { get; set; } = [];
}

internal sealed record RequestObservation(int Number, string Method, string Path, string Type, bool StaticAsset, string PathId);

internal sealed class ObserverWindow : Window
{
    private readonly WebView2 _web = new();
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
        Content = _web;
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
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            await _web.EnsureCoreWebView2Async(environment);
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
                try
                {
                    await RunStepAsync(step, result);
                }
                catch (Exception ex)
                {
                    result.Status = "infrastructure_error";
                    result.Infrastructure.Add($"step_{ExceptionKind(ex)}");
                    ExitCode = 1;
                }
                result.Path = CurrentPath();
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
        if (!string.IsNullOrWhiteSpace(step.Post))
            result.Post = await EvalBooleanAsync(Substitute(step.Post));
    }

    private async Task CaptureAsync(Step step, StepResult result, Func<Task> action)
    {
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
                lock (requests)
                {
                    if (requests.Count < 1000)
                        requests.Add(new RequestObservation(requests.Count + 1, SafeMethod(method), SanitizePath(uriText), SafeType(doc.RootElement.TryGetProperty("type", out var typeProperty) ? typeProperty.GetString() : null), IsStaticAsset(uriText), PathId(uriText)));
                }
            }
            catch { }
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
        try
        {
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Network.enable", "{}");
            networkEnabled = true;
            await action();
            await Task.Delay(Clamp(step.SettleMs ?? _plan.DefaultSettleMs, 0, 15000));
        }
        finally
        {
            if (networkEnabled)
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
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                JsonSerializer.Serialize(new { type = "rawKeyDown", key, code = key, windowsVirtualKeyCode = code, nativeVirtualKeyCode = code }));
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent",
                JsonSerializer.Serialize(new { type = "keyUp", key, code = key, windowsVirtualKeyCode = code, nativeVirtualKeyCode = code }));
            result.InputMethod = "Input.dispatchKeyEvent";
            result.TrustedInputDispatched = true;
        });
        if (!string.IsNullOrWhiteSpace(step.Post))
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
            var payload = JsonSerializer.Serialize(new { text = Substitute(step.Value ?? "") });
            await _web.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", payload);
        });
        if (!string.IsNullOrWhiteSpace(step.Post))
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
    // Stable 10-hex identity of the raw query-free path: lets a reviewer match a request to a known route without publishing the path.
    private static string PathId(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri)) return "0000000000";
        return Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(uri.AbsolutePath.ToLowerInvariant())))[..10].ToLowerInvariant();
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
            var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
            var window = new ObserverWindow(planFile, plan);
            app.Run(window);
            Environment.ExitCode = window.ExitCode;
        }
        catch
        {
            Environment.ExitCode = 1;
        }
    }
}
