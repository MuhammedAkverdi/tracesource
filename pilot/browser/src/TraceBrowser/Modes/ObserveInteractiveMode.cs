using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Trace;
using Trace.Browser.Ui;

namespace Trace.Browser.Modes;

/// <summary>
/// Etkilesimli gozlem: operator KENDISI tiklar; her gercek (isTrusted) tiklama/gonderim icin bir eylem baglami acilir,
/// istekler canli toplanir, tamamlaninca &lt;live-dir&gt;/clicks.jsonl dosyasina bir satir eklenir. Sag panel
/// &lt;live-dir&gt;/panel-view.json degistikce yeniden cizilir. Betikli tiklama listesi bu modda yoktur
/// (yalniz --selftest-clicks: test icin gercek isletim sistemi fare girdisi uretir).
/// </summary>
internal static partial class ObserveH1Mode
{
    private sealed class LiveAction
    {
        public required string Traceparent { get; init; }
        public required string Selector { get; init; }
        public required string Interaction { get; init; }
        public required bool Nav { get; init; }
        public string? PageUrl { get; init; }
        public required long ClickNano { get; init; }
        public required int Seq { get; init; }
        public DateTime CreatedUtc { get; } = DateTime.UtcNow;
        public DateTime LastActivityUtc { get; set; } = DateTime.UtcNow;
        public ClickedElementInfo? ClickedElement { get; set; }
        public List<string> FormFields { get; set; } = [];
        public List<ExtraRecordInfo> Extra { get; set; } = [];
        public List<CapturedNetworkCandidate> Candidates { get; } = [];
        public bool DocumentStamped { get; set; }
        public bool RedirectSeen { get; set; }
        public int Inflight { get; set; }
        public bool Finalized { get; set; }
    }

    private sealed class LiveClickLine
    {
        [JsonPropertyName("seq")] public int Seq { get; init; }
        [JsonPropertyName("pageUrl")] public string? PageUrl { get; init; }
        [JsonPropertyName("selector")] public required string Selector { get; init; }
        [JsonPropertyName("interaction")] public required string Interaction { get; init; }
        [JsonPropertyName("clickTimestampUnixNano")] public long ClickTimestampUnixNano { get; init; }
        [JsonPropertyName("completedAtUnixNano")] public long CompletedAtUnixNano { get; init; }
        [JsonPropertyName("method")] public string? Method { get; init; }
        [JsonPropertyName("url")] public string? Url { get; init; }
        [JsonPropertyName("traceparent")] public string? Traceparent { get; init; }
        [JsonPropertyName("clickedElement")] public ClickedElementInfo? ClickedElement { get; init; }
        [JsonPropertyName("formFields")] public IReadOnlyList<string>? FormFields { get; init; }
        [JsonPropertyName("note")] public string? Note { get; init; }
        [JsonPropertyName("networkCandidates")] public required IReadOnlyList<CapturedNetworkCandidate> NetworkCandidates { get; init; }
    }

    private sealed class SelftestItem
    {
        public string? NavigateUrl { get; set; }
        public string? PrepareScript { get; set; }
        public string Selector { get; set; } = string.Empty;
        public string? Key { get; set; }
        public int? StableTimeoutMs { get; set; }
    }

    private sealed record TargetProbe(string State, double X, double Y, double Left, double Top, double Width, double Height, string? CoveredBy);

    private static readonly JsonSerializerOptions LiveWriteOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private static readonly object DiagGate = new();
    private static void WriteDiag(string liveDir, object data)
    {
        try
        {
            var path = Path.Combine(liveDir, "diag.jsonl");
            var line = JsonSerializer.Serialize(data, LiveWriteOptions) + "\n";
            lock (DiagGate)
            {
                File.AppendAllText(path, line, new System.Text.UTF8Encoding(false));
            }
        }
        catch
        {
        }
    }

    private static async Task<string> ReadSharedTextAsync(string path)
    {
        using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        using var sr = new StreamReader(fs, System.Text.Encoding.UTF8);
        return await sr.ReadToEndAsync();
    }

    private static EvidenceView BuildStatusView(string level, string reason, string guidance, int? currentSeq = null) => new()
    {
        MetaTag = "OBSERVE",
        MetaId = currentSeq.HasValue ? $"click-{currentSeq.Value}" : "live",
        MetaCommit = string.Empty,
        StatusLevel = level,
        StatusReason = reason,
        CurrentSeq = currentSeq,
        Cards =
        [
            new EvidenceCard
            {
                Kind = "node",
                Type = "OBSERVE",
                State = level,
                Content = guidance
            }
        ]
    };

    private static void NotifyUncapturedClick(MainWindow window, string liveDir, string renderedPath, string? selector, string reason)
    {
        WriteDiag(liveDir, new
        {
            stage = "uncaptured_click",
            atMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            selector = selector ?? string.Empty,
            reason
        });
        _ = window.Dispatcher.InvokeAsync(async () =>
        {
            var warnView = BuildStatusView(
                "UYARI",
                "tıklama algılanamadı, tekrar tıklayın",
                "Son tıklama etkileşim hedefi olarak yakalanamadı; lütfen kontrole tekrar tıklayın.");
            window.RenderObservedView(warnView, "UYARI / tıklama algılanamadı, tekrar tıklayın");
            try
            {
                await File.WriteAllTextAsync(renderedPath, JsonSerializer.Serialize(new
                {
                    seq = 0,
                    status = "UYARI",
                    reason = "tıklama algılanamadı, tekrar tıklayın"
                }));
            }
            catch
            {
            }
        });
    }

    private static int RunInteractive(string[] args, string url)
    {
        var liveDir = GetOption(args, "--live-dir");
        if (string.IsNullOrWhiteSpace(liveDir))
        {
            ConsoleHost.WriteLine("OBSERVE_INTERACTIVE_LIVE_DIR_MISSING");
            return 2;
        }
        var selftestPath = GetOption(args, "--selftest-clicks");
        var screenshotPath = GetOption(args, "--screenshot");
        var exitAfterSelftest = args.Any(a => string.Equals(a, "--selftest-exit", StringComparison.OrdinalIgnoreCase));

        if (WebView2Runtime.DetectVersion() is null)
        {
            ConsoleHost.WriteLine("TRACE_STOPPED");
            ConsoleHost.WriteLine("WEBVIEW2_RUNTIME_NOT_AVAILABLE");
            return 3;
        }

        Directory.CreateDirectory(liveDir);
        var exitCode = 0;
        var application = new App { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        application.InitializeComponent();

        var workArea = SystemParameters.WorkArea;
        var winWidth = Math.Min(1480.0, Math.Max(1040.0, workArea.Width - 16.0));
        var winHeight = Math.Min(1120.0, Math.Max(700.0, workArea.Height - 16.0));
        var winLeft = Math.Max(workArea.Left, workArea.Left + Math.Floor((workArea.Width - winWidth) / 2.0));
        var winTop = Math.Max(workArea.Top, workArea.Top + Math.Floor((workArea.Height - winHeight) / 2.0));

        using var profile = SessionProfile.CreateEphemeral();
        using var sourceSession = new RuntimeWitnessMvcSourceSession();
        var window = new MainWindow(profile, sourceSession)
        {
            InitialUrl = url,
            IsObserveMode = true,
            WindowStartupLocation = WindowStartupLocation.Manual,
            Left = winLeft,
            Top = winTop,
            Width = winWidth,
            Height = winHeight
        };

        window.ContentRendered += async (_, _) =>
        {
            try
            {
                await ExecuteInteractiveAsync(window, application, liveDir, selftestPath, screenshotPath, exitAfterSelftest);
            }
            catch (Exception ex)
            {
                ConsoleHost.WriteLine("OBSERVE_INTERACTIVE_ERROR=" + ex.GetType().Name + ":" + ex.Message);
                exitCode = 1;
                application.Shutdown(exitCode);
            }
        };
        window.Closed += (_, _) => application.Shutdown(exitCode);

        application.Run(window);
        return exitCode;
    }

    private static async Task ExecuteInteractiveAsync(
        MainWindow window,
        Application application,
        string liveDir,
        string? selftestPath,
        string? screenshotPath,
        bool exitAfterSelftest)
    {
        var jsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
        var gate = new object();
        var actions = new Dictionary<string, LiveAction>(StringComparer.OrdinalIgnoreCase);
        var orphans = new List<(string Tp, DateTime At, CapturedNetworkCandidate Candidate)>();
        var subframeUris = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var seq = 0;
        var createdCount = 0;
        var finalizedCount = 0;
        var lastRenderedSeq = 0;
        var clicksPath = Path.Combine(liveDir, "clicks.jsonl");
        var panelPath = Path.Combine(liveDir, "panel-view.json");
        var renderedPath = Path.Combine(liveDir, "rendered.json");
        var lastPanelStamp = (Length: -1L, Ticks: -1L);
        string? lastPanelJson = null;
        var initialNavTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var hooksInstalled = 0;

        async Task InstallHooksBeforeNavigationAsync(CoreWebView2 core)
        {
            if (Interlocked.Exchange(ref hooksInstalled, 1) != 0) return;

            WriteDiag(liveDir, new { stage = "hooks_install_start", atMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), coreSource = core.Source });

            core.NavigationStarting += (_, navE) =>
                WriteDiag(liveDir, new { stage = "nav_starting", atMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), uri = navE.Uri, navId = navE.NavigationId });

            core.NavigationCompleted += (_, navE) =>
            {
                WriteDiag(liveDir, new
                {
                    stage = "nav_completed",
                    atMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    isSuccess = navE.IsSuccess,
                    navId = navE.NavigationId,
                    err = navE.WebErrorStatus.ToString(),
                    coreSource = core.Source
                });
                if (!string.IsNullOrEmpty(core.Source) && !string.Equals(core.Source, "about:blank", StringComparison.OrdinalIgnoreCase))
                {
                    initialNavTcs.TrySetResult(navE.IsSuccess);
                }
            };

            core.FrameNavigationStarting += (_, e) =>
            {
                lock (gate) { subframeUris.Add(e.Uri ?? string.Empty); }
            };

            core.WebMessageReceived += (_, e) =>
            {
                string? raw;
                try { raw = e.TryGetWebMessageAsString(); } catch { return; }
                if (string.IsNullOrEmpty(raw)) return;
                JsonDocument doc;
                try { doc = JsonDocument.Parse(raw); } catch { return; }
                using (doc)
                {
                    var root = doc.RootElement;
                    if (root.ValueKind != JsonValueKind.Object) return;
                    if (!root.TryGetProperty("kind", out var kind)) return;
                    var kindStr = kind.GetString();
                    if (kindStr == "uncapturedClick")
                    {
                        var uncSel = root.TryGetProperty("selector", out var us) ? us.GetString() : null;
                        var uncReason = root.TryGetProperty("reason", out var ur) ? ur.GetString() ?? "unknown" : "unknown";
                        NotifyUncapturedClick(window, liveDir, renderedPath, uncSel, uncReason);
                        return;
                    }
                    if (kindStr != "userAction") return;
                    var tp = root.GetProperty("traceparent").GetString();
                    if (string.IsNullOrEmpty(tp)) return;

                    var actionSeq = Interlocked.Increment(ref seq);
                    var action = new LiveAction
                    {
                        Traceparent = tp,
                        Selector = root.TryGetProperty("selector", out var s) ? s.GetString() ?? string.Empty : string.Empty,
                        Interaction = root.TryGetProperty("interaction", out var it) ? it.GetString() ?? "click" : "click",
                        Nav = root.TryGetProperty("nav", out var nv) && nv.ValueKind == JsonValueKind.True,
                        PageUrl = root.TryGetProperty("pageUrl", out var pu) ? pu.GetString() : null,
                        ClickNano = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() * 1_000_000L,
                        Seq = actionSeq
                    };
                    ApplySnapshotFromElement(action, root, jsonOptions);
                    lock (gate)
                    {
                        actions[tp] = action;
                        foreach (var orphan in orphans.Where(o => string.Equals(o.Tp, tp, StringComparison.OrdinalIgnoreCase)).ToList())
                        {
                            action.Candidates.Add(orphan.Candidate);
                            orphans.Remove(orphan);
                        }
                    }
                    var createdAfter = Interlocked.Increment(ref createdCount);
                    WriteDiag(liveDir, new
                    {
                        stage = "user_action",
                        atMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        seq = action.Seq,
                        createdCount = createdAfter,
                        selector = action.Selector,
                        interaction = action.Interaction,
                        nav = action.Nav,
                        pageUrl = action.PageUrl,
                        tp = action.Traceparent
                    });
                    // Sayfa belge istegi gondermeden once JS bu onayi bekler (tiklama tekrari).
                    try { core.PostWebMessageAsString("ack:" + tp); } catch { }

                    _ = window.Dispatcher.InvokeAsync(() =>
                    {
                        if (lastRenderedSeq < action.Seq)
                        {
                            var pendingMsg = $"BEKLİYOR / Tıklama #{action.Seq} algılandı ({action.Selector}) — zincir kuruluyor...";
                            var pendingView = BuildStatusView(
                                "BEKLIYOR",
                                $"Tıklama #{action.Seq} algılandı ({action.Selector}) — zincir kuruluyor...",
                                "Ag ve span kanıtları bekleniyor...",
                                action.Seq);
                            window.RenderObservedView(pendingView, pendingMsg);
                        }
                    });
                }
            };

            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, reqArgs) =>
            {
                var reqUri = reqArgs.Request.Uri ?? string.Empty;
                if (IsStaticAssetOrNoise(reqArgs.ResourceContext, reqUri)) return;
                var method = (reqArgs.Request.Method ?? "GET").ToUpperInvariant();
                var existingTp = TryGetHeader(reqArgs.Request.Headers, "traceparent");
                var isDocument = reqArgs.ResourceContext == CoreWebView2WebResourceContext.Document;
                var nowNano = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() * 1_000_000L;

                lock (gate)
                {
                    if (isDocument)
                    {
                        if (subframeUris.Contains(reqUri)) return; // alt cerceve belgesi: ana eyleme baglanmaz
                        var navAction = actions.Values
                            .Where(a => !a.Finalized && !a.DocumentStamped && !a.RedirectSeen &&
                                        (DateTime.UtcNow - a.CreatedUtc).TotalMilliseconds < 4000)
                            .OrderByDescending(a => a.Seq)
                            .FirstOrDefault();
                        if (navAction is null) return;
                        if (navAction.Candidates.Count > 0 && navAction.Candidates.Any(c => c.InitiatorType == "document")) return;
                        reqArgs.Request.Headers.SetHeader("traceparent", navAction.Traceparent);
                        navAction.DocumentStamped = true;
                        navAction.Inflight++;
                        navAction.LastActivityUtc = DateTime.UtcNow;
                        navAction.Candidates.Add(new CapturedNetworkCandidate
                        {
                            Method = method,
                            Url = reqUri,
                            RequestTimestampUnixNano = nowNano,
                            Traceparent = navAction.Traceparent,
                            InitiatedByClick = true,
                            InitiatorType = "document"
                        });
                        return;
                    }

                    // Belge disi: YALNIZ eylemin traceparent'ini tasiyan istekler (M1: damgasiz istek hicbir eyleme baglanmaz)
                    if (string.IsNullOrEmpty(existingTp)) return;
                    var candidate = new CapturedNetworkCandidate
                    {
                        Method = method,
                        Url = reqUri,
                        RequestTimestampUnixNano = nowNano,
                        Traceparent = existingTp,
                        InitiatedByClick = true,
                        InitiatorType = "xhr_or_fetch"
                    };
                    if (actions.TryGetValue(existingTp, out var owner) && !owner.Finalized)
                    {
                        owner.Candidates.Add(candidate);
                        owner.Inflight++;
                        owner.LastActivityUtc = DateTime.UtcNow;
                    }
                    else
                    {
                        orphans.Add((existingTp, DateTime.UtcNow, candidate));
                        orphans.RemoveAll(o => (DateTime.UtcNow - o.At).TotalSeconds > 10);
                    }
                }
            };

            core.WebResourceResponseReceived += (_, resArgs) =>
            {
                var reqUri = resArgs.Request.Uri ?? string.Empty;
                if (IsStaticAssetOrNoise(CoreWebView2WebResourceContext.All, reqUri)) return;
                var statusCode = resArgs.Response.StatusCode;
                lock (gate)
                {
                    foreach (var a in actions.Values.Where(x => !x.Finalized))
                    {
                        var match = a.Candidates.FirstOrDefault(c => string.Equals(c.Url, reqUri, StringComparison.OrdinalIgnoreCase));
                        if (match is null) continue;
                        a.LastActivityUtc = DateTime.UtcNow;
                        if (statusCode is 301 or 302 or 303 or 307 or 308) { a.RedirectSeen = true; continue; }
                        if (a.Inflight > 0) a.Inflight--;
                    }
                }
            };

            await core.AddScriptToExecuteOnDocumentCreatedAsync(CausalTrackerScript);
            WriteDiag(liveDir, new { stage = "hooks_install_done", atMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), coreSource = core.Source });
        }

        window.BeforeInitialNavigationAsync = InstallHooksBeforeNavigationAsync;

        for (var i = 0; i < 120 && window.Web.CoreWebView2 is null; i++) await Task.Delay(100);
        if (window.Web.CoreWebView2 is not { } core)
        {
            ConsoleHost.WriteLine("OBSERVE_INTERACTIVE_CORE_WEBVIEW2_NULL");
            application.Shutdown(1);
            return;
        }

        // MainWindow.OnLoaded tamamlanana kadar bekle (BeforeInitialNavigationAsync + Web.Source atamasi dahil).
        await Task.WhenAny(window.LoadedSetupCompleted, Task.Delay(15000));
        await InstallHooksBeforeNavigationAsync(core);

        if (string.IsNullOrEmpty(core.Source) || string.Equals(core.Source, "about:blank", StringComparison.OrdinalIgnoreCase))
        {
            await Task.WhenAny(initialNavTcs.Task, Task.Delay(15000));
        }
        else if (!initialNavTcs.Task.IsCompleted)
        {
            await Task.WhenAny(initialNavTcs.Task, Task.Delay(4000));
        }

        for (var i = 0; i < 80; i++)
        {
            try
            {
                var stateJson = await core.ExecuteScriptAsync(
                    "JSON.stringify({ rs: document.readyState, href: location.href, hasTracker: Boolean(window.__traceObserve), bodyReady: Boolean(document.body && document.body.children && document.body.children.length > 0) })");
                if (!string.IsNullOrWhiteSpace(stateJson) && stateJson != "null")
                {
                    var unq = JsonSerializer.Deserialize<string>(stateJson);
                    if (!string.IsNullOrWhiteSpace(unq))
                    {
                        using var sdoc = JsonDocument.Parse(unq);
                        var sr = sdoc.RootElement;
                        var rs = sr.TryGetProperty("rs", out var rse) ? rse.GetString() : null;
                        var href = sr.TryGetProperty("href", out var hre) ? hre.GetString() : null;
                        var hasTracker = sr.TryGetProperty("hasTracker", out var hte) && hte.ValueKind == JsonValueKind.True;
                        var bodyReady = sr.TryGetProperty("bodyReady", out var bre) && bre.ValueKind == JsonValueKind.True;
                        if (!hasTracker)
                        {
                            await core.ExecuteScriptAsync(CausalTrackerScript);
                        }
                        if (rs == "complete" && bodyReady && !string.IsNullOrEmpty(href) && href != "about:blank" && hasTracker)
                        {
                            break;
                        }
                    }
                }
            }
            catch
            {
            }
            await Task.Delay(100);
        }

        try
        {
            await core.ExecuteScriptAsync(CausalTrackerScript);
            await core.ExecuteScriptAsync("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 40))))");
        }
        catch
        {
        }

        async Task FinalizeAsync(LiveAction a)
        {
            JsTrackerSnapshot? snap = null;
            try
            {
                var raw = await core.ExecuteScriptAsync(
                    "window.__traceObserve ? JSON.stringify(window.__traceObserve.getSnapshot(" + JsonSerializer.Serialize(a.Traceparent) + ")) : null");
                if (!string.IsNullOrWhiteSpace(raw) && raw != "null")
                {
                    var unq = JsonSerializer.Deserialize<string>(raw);
                    if (!string.IsNullOrWhiteSpace(unq)) snap = JsonSerializer.Deserialize<JsTrackerSnapshot>(unq, jsonOptions);
                }
            }
            catch
            {
            }

            // Sayfa degistiyse (belge gezinmesi) yeni belgenin snapshot'i bu eyleme ait degildir; ilk mesajdaki degerleri koru.
            ClickedElementInfo? clicked = a.ClickedElement;
            var fields = a.FormFields;
            var extra = a.Extra;
            if (snap is not null && snap.ClickedElement is not null)
            {
                clicked = snap.ClickedElement;
                if (snap.FormFields is { Count: > 0 }) fields = snap.FormFields;
                if (snap.ExtraRecords is { Count: > 0 }) extra = snap.ExtraRecords;
            }

            List<CapturedNetworkCandidate> candidates;
            lock (gate)
            {
                a.Finalized = true;
                candidates = a.Candidates.Select(c => new CapturedNetworkCandidate
                {
                    Method = c.Method,
                    Url = c.Url,
                    RequestTimestampUnixNano = c.RequestTimestampUnixNano,
                    Traceparent = c.Traceparent,
                    InitiatedByClick = true,
                    InitiatorType = c.InitiatorType,
                    ClickedElement = clicked,
                    FormFields = fields
                }).ToList();
            }

            var primary = candidates.Count == 1 ? candidates[0] : null;
            var completed = new DateTimeOffset(a.LastActivityUtc).ToUnixTimeMilliseconds() * 1_000_000L;
            var records = new List<(string Selector, string Interaction)> { (a.Selector, a.Interaction) };
            foreach (var x in extra)
            {
                if (!string.IsNullOrEmpty(x.Selector) && !records.Any(r => r.Selector == x.Selector && r.Interaction == (x.Interaction ?? "submit")))
                {
                    records.Add((x.Selector!, x.Interaction ?? "submit"));
                }
            }

            var sb = new System.Text.StringBuilder();
            foreach (var (sel, inter) in records)
            {
                var line = new LiveClickLine
                {
                    Seq = a.Seq,
                    PageUrl = a.PageUrl,
                    Selector = sel,
                    Interaction = inter,
                    ClickTimestampUnixNano = a.ClickNano,
                    CompletedAtUnixNano = completed,
                    Method = primary?.Method,
                    Url = primary?.Url,
                    Traceparent = primary?.Traceparent,
                    ClickedElement = clicked,
                    FormFields = fields,
                    Note = candidates.Count == 0 ? "bu tıklama sunucuya istek göndermedi" : null,
                    NetworkCandidates = candidates
                };
                sb.Append(JsonSerializer.Serialize(line, LiveWriteOptions)).Append('\n');
            }
            using (var fs = new FileStream(clicksPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
            using (var w = new StreamWriter(fs, new System.Text.UTF8Encoding(false)))
            {
                await w.WriteAsync(sb.ToString());
            }
            var finAfter = Interlocked.Increment(ref finalizedCount);
            WriteDiag(liveDir, new
            {
                stage = "action_finalized",
                atMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                seq = a.Seq,
                selector = a.Selector,
                candidates = candidates.Count,
                note = candidates.Count == 0 ? "no_request" : null,
                finalizedCount = finAfter
            });
        }

        var finalizing = new HashSet<string>();
        var finalizeTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(120) };
        finalizeTimer.Tick += async (_, _) =>
        {
            List<LiveAction> due;
            lock (gate)
            {
                var now = DateTime.UtcNow;
                due = actions.Values.Where(a =>
                {
                    if (a.Finalized || finalizing.Contains(a.Traceparent)) return false;
                    var age = (now - a.CreatedUtc).TotalMilliseconds;
                    var quiet = (now - a.LastActivityUtc).TotalMilliseconds;
                    if (a.Candidates.Count == 0) return age > (a.Nav ? 2500 : 1800);
                    if (a.Inflight > 0) return age > 12000;
                    return quiet > 450;
                }).ToList();
                foreach (var a in due) finalizing.Add(a.Traceparent);
            }
            foreach (var a in due)
            {
                try { await FinalizeAsync(a); } catch (Exception ex) { ConsoleHost.WriteLine("OBSERVE_INTERACTIVE_FINALIZE_ERROR=" + ex.Message); }
            }
        };
        finalizeTimer.Start();

        var panelTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(250) };
        panelTimer.Tick += async (_, _) =>
        {
            try
            {
                if (!File.Exists(panelPath)) return;
                var info = new FileInfo(panelPath);
                var stamp = (info.Length, info.LastWriteTimeUtc.Ticks);
                if (stamp == lastPanelStamp) return;
                var json = await ReadSharedTextAsync(panelPath);
                if (string.IsNullOrWhiteSpace(json) || json == lastPanelJson)
                {
                    lastPanelStamp = stamp;
                    return;
                }
                var view = JsonSerializer.Deserialize<EvidenceView>(json);
                if (view is null) return;
                lastPanelStamp = stamp;
                lastPanelJson = json;
                lastRenderedSeq = Math.Max(lastRenderedSeq, view.CurrentSeq ?? 0);
                window.RenderObservedView(view, $"{view.StatusLevel} / {view.StatusReason}");
                await File.WriteAllTextAsync(renderedPath, JsonSerializer.Serialize(new
                {
                    seq = view.CurrentSeq ?? 0,
                    status = view.StatusLevel,
                    reason = view.StatusReason,
                    enrichmentPending = view.StaticEnrichmentPending
                }));
            }
            catch (IOException)
            {
            }
            catch (JsonException)
            {
            }
        };
        panelTimer.Start();

        window.Closed += (_, _) => { finalizeTimer.Stop(); panelTimer.Stop(); };

        // Hazir sinyali verilmeden once durum cubugunda "Hazır — tıklayabilirsiniz" gorunmeli
        // (eger daha once erken bir tiklama yakalanmissa onun durumu korunur).
        await Application.Current.Dispatcher.InvokeAsync(() =>
        {
            if (Volatile.Read(ref createdCount) == 0 && lastRenderedSeq == 0)
            {
                var readyView = BuildStatusView(
                    "HAZIR",
                    "Hazır — tıklayabilirsiniz",
                    "Uygulamada incelemek istediğiniz kontrole tıklayın.");
                window.RenderObservedView(readyView, "Hazır — tıklayabilirsiniz");
            }
            window.Activate();
            window.Web.Focus();
            window.UpdateLayout();
        }, DispatcherPriority.Render);

        if (Volatile.Read(ref createdCount) == 0 && lastRenderedSeq == 0)
        {
            await File.WriteAllTextAsync(renderedPath, JsonSerializer.Serialize(new
            {
                seq = 0,
                status = "HAZIR",
                reason = "Hazır — tıklayabilirsiniz"
            }));
        }

        await File.WriteAllTextAsync(Path.Combine(liveDir, "ready"), DateTimeOffset.UtcNow.ToString("o"));
        WriteDiag(liveDir, new
        {
            stage = "ready_written",
            atMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            coreSource = core.Source,
            statusBar = "Hazır — tıklayabilirsiniz",
            earlyCaptured = Volatile.Read(ref createdCount)
        });
        ConsoleHost.WriteLine("OBSERVE_INTERACTIVE_READY");

        if (!string.IsNullOrEmpty(selftestPath) && File.Exists(selftestPath))
        {
            var items = JsonSerializer.Deserialize<List<SelftestItem>>(await File.ReadAllTextAsync(selftestPath), jsonOptions) ?? [];
            var panelState = await RunSelftestAsync(window, core, items, () => Volatile.Read(ref finalizedCount), () => { lock (gate) { return actions.Count; } }, liveDir);
            if (!string.IsNullOrEmpty(screenshotPath))
            {
                var label = panelState.TimedOut
                    ? (panelState.EnrichmentPending
                        ? "ZAMAN ASIMI: kod okuma zenginlestirmesi bitmedi (son durum: " + panelState.Status + ")"
                        : "ZAMAN ASIMI: panel BEKLIYOR disina gecmedi (son durum: " + (panelState.Status.Length == 0 ? "yok" : panelState.Status) + ")")
                    : null;
                await SaveCompositeScreenshotAsync(window, core, screenshotPath, label);
                await AppendSelftestLogAsync(liveDir, new { action = "screenshot", panelStatus = panelState.Status, panelSeq = panelState.Seq, timedOut = panelState.TimedOut, enrichmentPending = panelState.EnrichmentPending });
            }
            await File.WriteAllTextAsync(Path.Combine(liveDir, "selftest.done"), "ok");
            if (exitAfterSelftest) window.Close();
        }
    }

    private static void ApplySnapshotFromElement(LiveAction action, JsonElement root, JsonSerializerOptions options)
    {
        try
        {
            if (root.TryGetProperty("clickedElement", out var ce) && ce.ValueKind == JsonValueKind.Object)
            {
                action.ClickedElement = JsonSerializer.Deserialize<ClickedElementInfo>(ce.GetRawText(), options);
            }
            if (root.TryGetProperty("extraRecords", out var er) && er.ValueKind == JsonValueKind.Array)
            {
                action.Extra = JsonSerializer.Deserialize<List<ExtraRecordInfo>>(er.GetRawText(), options) ?? [];
            }
            if (root.TryGetProperty("formFields", out var ff) && ff.ValueKind == JsonValueKind.Array)
            {
                action.FormFields = JsonSerializer.Deserialize<List<string>>(ff.GetRawText(), options) ?? [];
            }
        }
        catch
        {
        }
    }

    // ------------------------------------------------------------------ test: gercek isletim sistemi girdisi
    private static async Task<SelftestPanelState> RunSelftestAsync(MainWindow window, CoreWebView2 core, List<SelftestItem> items, Func<int> finalized, Func<int> created, string liveDir)
    {
        var renderedPath = Path.Combine(liveDir, "rendered.json");
        await Task.Delay(800);
        var before = created();
        foreach (var item in items)
        {
            if (!string.IsNullOrWhiteSpace(item.NavigateUrl))
            {
                var navTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                void OnDone(object? s, CoreWebView2NavigationCompletedEventArgs e) => navTcs.TrySetResult(true);
                core.NavigationCompleted += OnDone;
                try
                {
                    core.Navigate(item.NavigateUrl);
                    await Task.WhenAny(navTcs.Task, Task.Delay(10000));
                }
                finally
                {
                    core.NavigationCompleted -= OnDone;
                }
                await Task.Delay(400);
            }

            if (!string.IsNullOrWhiteSpace(item.PrepareScript))
            {
                await core.ExecuteScriptAsync(item.PrepareScript);
                await Task.Delay(150);
            }

            var sel = JsonSerializer.Serialize(item.Selector);
            var probe = await WaitForStableTargetAsync(core, sel, item.StableTimeoutMs ?? 8000, async hover =>
            {
                // Fareyle uzerine gelince acilan denetimler (hover) icin: gercek fare hareketi, sonra yeniden olcum
                var hoverAt = await Application.Current.Dispatcher.InvokeAsync(() =>
                {
                    window.Activate();
                    return window.Web.PointToScreen(new Point(hover.X, hover.Y));
                });
                NativeInput.HoverAt((int)Math.Round(hoverAt.X), (int)Math.Round(hoverAt.Y));
                await Task.Delay(300);
            });
            if (probe.State != "ok")
            {
                ConsoleHost.WriteLine("OBSERVE_SELFTEST_SKIPPED=" + item.Selector + " reason=" + probe.State + (probe.CoveredBy is null ? "" : " coveredBy=" + probe.CoveredBy));
                await AppendSelftestLogAsync(liveDir, new { selector = item.Selector, action = "skipped", reason = probe.State, coveredBy = probe.CoveredBy });
                continue;
            }
            var hasTracker = await core.ExecuteScriptAsync("Boolean(window.__traceObserve)");
            if (hasTracker != "true") await core.ExecuteScriptAsync(CausalTrackerScript);
            var cssX = probe.X;
            var cssY = probe.Y;

            var createdBefore = created();
            if (!string.IsNullOrEmpty(item.Key))
            {
                var mainHwnd = await Application.Current.Dispatcher.InvokeAsync(() =>
                {
                    window.Activate();
                    window.Web.Focus();
                    window.UpdateLayout();
                    return new WindowInteropHelper(window).Handle;
                }, DispatcherPriority.Render);
                await Task.Delay(80);
                NativeInput.PressKey(mainHwnd, item.Key!);
                for (var w = 0; w < 50 && created() <= createdBefore; w++) await Task.Delay(50);
            }
            else
            {
                // Gercek fare yalniz pencere gercekten noktanin ustundeyse tiklar (baska pencere onde ise yanlis pencereye tiklanmaz)
                var registered = false;
                var obscured = false;
                for (var attempt = 1; attempt <= 2 && !registered && !obscured; attempt++)
                {
                    var screen = await Application.Current.Dispatcher.InvokeAsync(() =>
                    {
                        window.Activate();
                        window.Web.Focus();
                        window.UpdateLayout();
                        return window.Web.PointToScreen(new Point(cssX, cssY));
                    }, DispatcherPriority.Render);
                    var hwnd = await Application.Current.Dispatcher.InvokeAsync(() => new WindowInteropHelper(window).Handle);
                    var sx = (int)Math.Round(screen.X);
                    var sy = (int)Math.Round(screen.Y);
                    if (!await NativeInput.EnsureWindowAtPointAsync(hwnd, sx, sy))
                    {
                        obscured = true;
                        ConsoleHost.WriteLine("OBSERVE_SELFTEST_SKIPPED=" + item.Selector + " reason=window-obscured");
                        await AppendSelftestLogAsync(liveDir, new { selector = item.Selector, action = "skipped", reason = "window-obscured" });
                        break;
                    }
                    await Task.Delay(120);
                    var recheck = await ProbeTargetAsync(core, sel);
                    if (recheck.State != "ok" || Math.Abs(recheck.Left - probe.Left) > 0.5 || Math.Abs(recheck.Top - probe.Top) > 0.5)
                    {
                        ConsoleHost.WriteLine("OBSERVE_SELFTEST_SKIPPED=" + item.Selector + " reason=moved-before-click");
                        await AppendSelftestLogAsync(liveDir, new { selector = item.Selector, action = "skipped", reason = "moved-before-click", coveredBy = recheck.CoveredBy });
                        obscured = true;
                        break;
                    }
                    var clickResult = NativeInput.ClickAt(hwnd, sx, sy);
                    await AppendSelftestLogAsync(liveDir, new { selector = item.Selector, action = "click-sent", attempt, clickResult.CursorMoved, clickResult.SendInputCount, clickResult.UsedPostMessage });
                    // Gercek tiklama her zaman bir eylem acar; 3 sn icinde acilmadiysa tiklama pencereye ulasmamistir -> bir kez yeniden dene
                    for (var i = 0; i < 30 && created() == createdBefore; i++) await Task.Delay(100);
                    registered = created() > createdBefore;
                    if (!registered && attempt == 1) await AppendSelftestLogAsync(liveDir, new { selector = item.Selector, action = "retry", reason = "click-not-registered" });
                }
                if (obscured) continue;
                if (!registered) NotifyUncapturedClick(window, liveDir, renderedPath, item.Selector, "selftest-click-not-captured");
            }
            await AppendSelftestLogAsync(liveDir, new { selector = item.Selector, action = "clicked" });

            // Tiklama bir eylem actiysa TUM eylemler (gecikenler dahil) bitene kadar bekle; sonraki tiklama / ekran goruntusu bitmemis zincire denk gelmesin
            for (var i = 0; i < 30 && created() == createdBefore; i++) await Task.Delay(100);
            for (var i = 0; i < 400 && finalized() < created(); i++) await Task.Delay(100);
            await Task.Delay(400);
        }

        // Panelin son eylemi BEKLIYOR disi bir durumda gosterdiginden emin ol (yoksa zaman asimi etiketi)
        var expected = created();
        var lastSeq = 0;
        var lastStatus = "";
        var lastPending = false;
        if (expected <= before) return new SelftestPanelState(lastSeq, "TIKLAMA_YOK", false);
        for (var i = 0; i < 2400; i++)
        {
            try
            {
                if (File.Exists(renderedPath))
                {
                    var doc = JsonDocument.Parse(await ReadSharedTextAsync(renderedPath));
                    lastSeq = doc.RootElement.TryGetProperty("seq", out var sq) ? sq.GetInt32() : 0;
                    lastStatus = doc.RootElement.TryGetProperty("status", out var st) ? st.GetString() ?? "" : "";
                    lastPending = doc.RootElement.TryGetProperty("enrichmentPending", out var ep) && ep.ValueKind == JsonValueKind.True;
                    // Ekran goruntusu zenginlestirilmis (kaynak satirli) panelden alinir; ilk hizli panel yeterli degildir
                    if (lastSeq >= expected && lastStatus != "BEKLIYOR" && lastStatus.Length > 0 && !lastPending) return new SelftestPanelState(lastSeq, lastStatus, false);
                }
            }
            catch
            {
            }
            await Task.Delay(100);
        }
        return new SelftestPanelState(lastSeq, lastStatus, true, lastPending);
    }

    // Left/Top SAYFA koordinatidir: scrollIntoView hareketli hedefi gorunum alaninda hep ortaladigindan gorunum koordinati hareketi gizler.
    // Hedefi kaydir, yerlesim iki ardisik olcumde ayni olana ve merkez noktasi hedefin kendisi/cocugu olana kadar bekler; olmazsa nedenini dondurur.
    private static async Task<TargetProbe> WaitForStableTargetAsync(CoreWebView2 core, string sel, int timeoutMs, Func<TargetProbe, Task> hoverAsync)
    {
        var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        TargetProbe? previous = null;
        TargetProbe last;
        (double, double)? hovered = null;
        do
        {
            last = await ProbeTargetAsync(core, sel);
            if (last.State == "covered" && previous is { State: "covered" } && SameRect(previous, last) && hovered != (last.X, last.Y))
            {
                hovered = (last.X, last.Y);
                await hoverAsync(last);
                previous = null;
                continue;
            }
            if (last.State == "ok" && previous is { State: "ok" } && SameRect(previous, last)) return last;
            previous = last;
            await Task.Delay(100);
        }
        while (DateTime.UtcNow < deadline);
        return last.State == "ok" ? last with { State = "unstable" } : last;
    }

    private static bool SameRect(TargetProbe a, TargetProbe b) =>
        Math.Abs(a.Left - b.Left) <= 0.5 && Math.Abs(a.Top - b.Top) <= 0.5 && Math.Abs(a.Width - b.Width) <= 0.5 && Math.Abs(a.Height - b.Height) <= 0.5;

    private static async Task<TargetProbe> ProbeTargetAsync(CoreWebView2 core, string sel)
    {
        var raw = await core.ExecuteScriptAsync(
            "(() => { const el = document.querySelector(" + sel + "); if (!el) return JSON.stringify({s:'not-found'}); " +
            "el.scrollIntoView({block:'center',inline:'center',behavior:'instant'}); " +
            "const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return JSON.stringify({s:'empty'}); " +
            "const x = r.left + r.width / 2, y = r.top + r.height / 2; const t = document.elementFromPoint(x, y); " +
            "const hit = !!t && (t === el || el.contains(t)); " +
            "return JSON.stringify({s: hit ? 'ok' : (t ? 'covered' : 'offscreen'), x, y, l: r.left + scrollX, t: r.top + scrollY, w: r.width, h: r.height, by: t && !hit ? t.tagName.toLowerCase() + (t.id ? '#' + t.id : '') : null}); })()");
        try
        {
            var el = JsonSerializer.Deserialize<JsonElement>(JsonSerializer.Deserialize<string>(raw)!);
            double Num(string n) => el.TryGetProperty(n, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : 0;
            return new TargetProbe(el.GetProperty("s").GetString() ?? "unknown", Num("x"), Num("y"), Num("l"), Num("t"), Num("w"), Num("h"),
                el.TryGetProperty("by", out var by) && by.ValueKind == JsonValueKind.String ? by.GetString() : null);
        }
        catch
        {
            return new TargetProbe("probe-error", 0, 0, 0, 0, 0, 0, null);
        }
    }

    private static async Task AppendSelftestLogAsync(string liveDir, object entry) =>
        await File.AppendAllTextAsync(Path.Combine(liveDir, "selftest-log.jsonl"), JsonSerializer.Serialize(entry, LiveWriteOptions) + Environment.NewLine);

    private sealed record SelftestPanelState(int Seq, string Status, bool TimedOut, bool EnrichmentPending = false);

    private static class NativeInput
    {
        public readonly record struct ClickResult(bool CursorMoved, uint SendInputCount, bool UsedPostMessage, uint TargetHwndPid);

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }

        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }

        [StructLayout(LayoutKind.Explicit)]
        private struct INPUTUNION
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT { public uint type; public INPUTUNION u; }

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT { public int X, Y; }

        private const uint GA_ROOT = 2;
        private const uint WM_MOUSEMOVE = 0x0200;
        private const uint WM_LBUTTONDOWN = 0x0201;
        private const uint WM_LBUTTONUP = 0x0202;
        private const uint WM_KEYDOWN = 0x0100;
        private const uint WM_KEYUP = 0x0101;
        private static readonly IntPtr MK_LBUTTON = new(0x0001);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint n, INPUT[] inputs, int size);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetCursorPos(int x, int y);

        [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(POINT p);
        [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int cmd);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

        [DllImport("user32.dll")]
        private static extern IntPtr ChildWindowFromPointEx(IntPtr hwndParent, POINT pt, uint uFlags);

        [DllImport("user32.dll")]
        private static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        private static bool WindowOwnsPoint(IntPtr hwnd, int x, int y)
        {
            var at = WindowFromPoint(new POINT { X = x, Y = y });
            return at != IntPtr.Zero && GetAncestor(at, GA_ROOT) == hwnd;
        }

        /// <summary>Pencereyi one getirir ve noktanin gercekten bu pencereye ait oldugunu dogrular; olmazsa false (tiklama yapilmaz).</summary>
        public static async Task<bool> EnsureWindowAtPointAsync(IntPtr hwnd, int x, int y)
        {
            for (var i = 0; i < 6; i++)
            {
                if (WindowOwnsPoint(hwnd, x, y)) return true;
                if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
                keybd_event(0x12, 0, 0, UIntPtr.Zero);
                keybd_event(0x12, 0, 2, UIntPtr.Zero);
                SetForegroundWindow(hwnd);
                BringWindowToTop(hwnd);
                await Task.Delay(200);
            }
            return WindowOwnsPoint(hwnd, x, y);
        }

        private static IntPtr FindDeepestTargetHwnd(IntPtr mainHwnd, int screenX, int screenY)
        {
            var pt = new POINT { X = screenX, Y = screenY };
            var hwnd = WindowFromPoint(pt);
            if (hwnd != IntPtr.Zero && mainHwnd != IntPtr.Zero)
            {
                var root = GetAncestor(hwnd, GA_ROOT);
                if (root == mainHwnd) return hwnd;
            }
            if (mainHwnd == IntPtr.Zero) return hwnd;

            var current = mainHwnd;
            for (var depth = 0; depth < 16; depth++)
            {
                var clientPt = new POINT { X = screenX, Y = screenY };
                if (!ScreenToClient(current, ref clientPt)) break;
                var child = ChildWindowFromPointEx(current, clientPt, 0x0001 | 0x0002); // CWP_SKIPINVISIBLE | CWP_SKIPDISABLED
                if (child == IntPtr.Zero || child == current) break;
                current = child;
            }
            return current;
        }

        public static void HoverAt(int x, int y)
        {
            SetCursorPos(x, y);
            var right = new INPUT { type = 0, u = new INPUTUNION { mi = new MOUSEINPUT { dx = 1, dwFlags = 0x0001 } } };
            var left = new INPUT { type = 0, u = new INPUTUNION { mi = new MOUSEINPUT { dx = -1, dwFlags = 0x0001 } } };
            SendInput(2, [right, left], Marshal.SizeOf<INPUT>());
        }

        private static IntPtr MakeLParam(int x, int y) => new(((y & 0xFFFF) << 16) | (x & 0xFFFF));

        public static ClickResult ClickAt(IntPtr mainHwnd, int x, int y)
        {
            if (mainHwnd != IntPtr.Zero)
            {
                try { SetForegroundWindow(mainHwnd); } catch { }
            }
            var cursorMoved = SetCursorPos(x, y);
            Thread.Sleep(60);
            var down = new INPUT { type = 0, u = new INPUTUNION { mi = new MOUSEINPUT { dwFlags = 0x0002 } } };
            var up = new INPUT { type = 0, u = new INPUTUNION { mi = new MOUSEINPUT { dwFlags = 0x0004 } } };
            var sent = SendInput(2, [down, up], Marshal.SizeOf<INPUT>());

            var targetHwnd = FindDeepestTargetHwnd(mainHwnd, x, y);
            uint targetPid = 0;
            if (targetHwnd != IntPtr.Zero) GetWindowThreadProcessId(targetHwnd, out targetPid);

            var usedPost = false;
            // Gercek girdi (SendInput) hic gonderilemediyse HWND teslimi; aksi halde ikinci bir tiklama uretilmez (cift tiklama / yanlis nokta riski)
            if (sent == 0 && targetHwnd != IntPtr.Zero)
            {
                var clientPt = new POINT { X = x, Y = y };
                if (ScreenToClient(targetHwnd, ref clientPt))
                {
                    var lParam = MakeLParam(clientPt.X, clientPt.Y);
                    PostMessage(targetHwnd, WM_MOUSEMOVE, IntPtr.Zero, lParam);
                    Thread.Sleep(15);
                    PostMessage(targetHwnd, WM_LBUTTONDOWN, MK_LBUTTON, lParam);
                    Thread.Sleep(25);
                    PostMessage(targetHwnd, WM_LBUTTONUP, IntPtr.Zero, lParam);
                    usedPost = true;
                }
            }
            return new ClickResult(cursorMoved, sent, usedPost, targetPid);
        }

        public static void PressKey(IntPtr mainHwnd, string key)
        {
            if (mainHwnd != IntPtr.Zero)
            {
                try { SetForegroundWindow(mainHwnd); } catch { }
            }
            ushort vk = key.Equals("Enter", StringComparison.OrdinalIgnoreCase) ? (ushort)0x0D : (ushort)key[0];
            var down = new INPUT { type = 1, u = new INPUTUNION { ki = new KEYBDINPUT { wVk = vk } } };
            var up = new INPUT { type = 1, u = new INPUTUNION { ki = new KEYBDINPUT { wVk = vk, dwFlags = 0x0002 } } };
            var sent = SendInput(2, [down, up], Marshal.SizeOf<INPUT>());
            if (sent < 2 && mainHwnd != IntPtr.Zero)
            {
                PostMessage(mainHwnd, WM_KEYDOWN, new IntPtr(vk), IntPtr.Zero);
                Thread.Sleep(20);
                PostMessage(mainHwnd, WM_KEYUP, new IntPtr(vk), IntPtr.Zero);
            }
        }
    }
}
