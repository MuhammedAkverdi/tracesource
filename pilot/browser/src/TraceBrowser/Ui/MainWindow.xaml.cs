extern alias G8Host;
using System.Runtime.InteropServices;
using G8Host::Trace.RuntimeWitness.G8ResponseSpike;
using System.Text.Json;
using System.Windows;
using System.Windows.Input;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Trace;

namespace Trace.Browser.Ui;

/// <summary>
/// The portable TRACE Browser window: a minimal Chrome-like shell on the left and
/// the TRACE evidence panel on the right (V10 section 18).
///
/// The browser is a client of the existing V9 local TRACE server and nothing more.
/// It runs no matcher, infers no node and never decides what is CONFIRMED.
/// </summary>
public partial class MainWindow : Window
{
    private readonly SessionProfile _profile;
    private readonly TraceServerClient _client = new();
    private readonly BrowserSessionJournal _sessionJournal = new();

    private CoreWebView2Environment? _environment;
    private RuntimeWitnessOwnedBrowserTarget? _ownedTarget;
    private NextInteractionController? _interaction;
    private RuntimeWitnessBrowserBridge? _runtimeWitness;
    // Fixed phase names and durations only; never source, response or session data.
    public Dictionary<string, long> LastArmTimingsMs { get; } = new();
    public long LastSessionSetupMs { get; private set; }
    private int _sessionSetupGeneration;

    private async Task CloseRuntimeWitnessAsync()
    {
        var bridge = _runtimeWitness; _runtimeWitness = null;
        if (_interaction != null) _interaction.RuntimeWitnessBrowser = null;
        if (bridge != null) await bridge.DisposeAsync();
    }
    private async Task OpenRuntimeWitnessAsync()
    {
        await CloseRuntimeWitnessAsync();
        if (!_ready || !_client.HasToken || _ownedTarget == null || _interaction == null ||
            !Uri.TryCreate(Web.CoreWebView2.Source, UriKind.Absolute, out var current) ||
            current.Scheme != "http" || !current.IsLoopback) return;
        var launch = await _client.GetRuntimeWitnessBrowserLaunchAsync();
        if (launch == null || !_ready || !_client.HasToken) return;
        _mvcSession?.Bind(launch);
        try {
            var bridge = await RuntimeWitnessBrowserBridge.OpenProductAsync(Web.CoreWebView2, launch,
                new Uri(current.GetLeftPart(UriPartial.Authority)), _ownedTarget);
            if (!_ready || !_client.HasToken || Web.CoreWebView2.Source != current.AbsoluteUri) { await bridge.DisposeAsync(); return; }
            _runtimeWitness = bridge; _interaction.RuntimeWitnessBrowser = bridge;
        } catch (InvalidOperationException) { /* Missing prerequisites preserve A1-A8. */ }
    }
    // V12.7-A5: V8 callsite instrumentation of this WebView for the unlocked session.
    private readonly DynamicDomRegistry _dynamicDom = new();
    private readonly NetworkCausalityRegistry _networkCausality = new();
    private readonly BrowserCdpVerifier _browserCdp = new();
    private readonly NavigationCdpVerifier _navigationCdp = new();
    // V12.7-A8: live source authority; the served-source set is fetched after each interaction.
    private readonly LiveSourceVerifier _liveSource = new();
    private UiSourceRazorAuthority _uiSourceAuthority = new();
    private readonly OwnedRazorSourceRegistration? _ownedRazorSource;
    private readonly OwnedMvcRazorRegistration? _ownedMvcSource;
    private RuntimeWitnessMvcSourceSession? _mvcSession;
    private readonly string? _mvcNode, _mvcParser;
    private readonly Uri? _ownedRazorAddress;
    private string? _liveSourceSnapshot;
    private string? _parseInertScript;
    private bool _ready;
    private int _backendRenderGeneration;
    private int _confidenceGeneration;
    private bool _confidenceActive;
    private readonly BrowserObservation _observations = new();

    // The standard product constructor is also used by the native observer.
    // Reflection does not supply omitted optional arguments.
    internal MainWindow(SessionProfile profile) : this(profile, null, null) { }
    internal MainWindow(SessionProfile profile, OwnedRazorSourceRegistration? sourceRegistration, Uri? sourceAddress)
    {
        if ((sourceRegistration == null) != (sourceAddress == null)) throw new ArgumentException("G8_RAZOR_REGISTRATION_PAIR_REQUIRED");
        _ownedRazorSource = sourceRegistration; _ownedRazorAddress = sourceAddress;
        if (sourceRegistration == null) _mvcSession = new();
        _profile = profile;
        InitializeComponent();
        Loaded += OnLoaded;
        Closed += OnClosed;
    }
    internal MainWindow(SessionProfile profile, RuntimeWitnessMvcSourceSession sourceSession) : this(profile)
    { _mvcSession?.Dispose(); _mvcSession = sourceSession; }
    internal MainWindow(SessionProfile profile, OwnedMvcRazorRegistration sourceRegistration, Uri sourceAddress, string node, string parser)
        : this(profile)
    {
        ArgumentNullException.ThrowIfNull(sourceRegistration); ArgumentNullException.ThrowIfNull(sourceAddress);
        _ownedMvcSource = sourceRegistration; _ownedRazorAddress = sourceAddress;
        _mvcNode = node; _mvcParser = parser;
    }

    /// <summary>Optional start address, already checked against the scheme policy.</summary>
    internal string? InitialUrl { get; set; }
    internal bool IsObserveMode { get; set; }
    internal Func<CoreWebView2, Task>? BeforeInitialNavigationAsync { get; set; }
    private readonly TaskCompletionSource<bool> _loadedSetupTcs = new(TaskCreationOptions.RunContinuationsAsynchronously);
    internal Task LoadedSetupCompleted => _loadedSetupTcs.Task;

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        try
        {
            // V10 section 15: a TRACE-owned, per-run profile outside the customer repo.
            if (IsObserveMode)
            {
                TokenBorder.Visibility = Visibility.Collapsed;
                ServerStatus.Text = "GÖZLEM AKTİF";
                ServerBadge.Background = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(0x0D, 0x74, 0x52));
                StatusBorder.Visibility = Visibility.Visible;
                StatusLine.Text = "BAĞLANIYOR — sayfa yükleniyor...";
            }
            _ownedTarget = await RuntimeWitnessOwnedBrowserTarget.CreateAsync(_profile);
            _environment = _ownedTarget.EnvironmentInstance;

            await Web.EnsureCoreWebView2Async(_environment);
            if (!await _ownedTarget.BindAsync(Web.CoreWebView2))
            {
                SetStatus("UNVERIFIED / RW_S2_BROWSER_TARGET_OWNERSHIP");
            }
        }
        catch (Exception error) when (error is WebView2RuntimeNotFoundException or COMException or InvalidOperationException)
        {
            SetStatus("TRACE_STOPPED / WEBVIEW2_RUNTIME_NOT_AVAILABLE");
            _loadedSetupTcs.TrySetResult(false);
            return;
        }

        var core = Web.CoreWebView2;
        if (_ownedMvcSource != null && _ownedTarget != null) {
            _uiSourceAuthority = new UiSourceRazorAuthority(_ownedMvcSource, _ownedTarget, _ownedRazorAddress!, _mvcNode!, _mvcParser!);
            await _uiSourceAuthority.AttachAsync(core);
        } else if (_mvcSession != null && _ownedTarget != null) {
            try {
                _uiSourceAuthority = new UiSourceRazorAuthority(_mvcSession, _ownedTarget,
                    Path.Combine(AppContext.BaseDirectory, "mvc-parser", "node.exe"),
                    Path.Combine(AppContext.BaseDirectory, "mvc-parser", "BrowserParserSpike", "MvcOpeningInput.mjs"));
                await _uiSourceAuthority.AttachAsync(core);
            } catch (InvalidOperationException) { _uiSourceAuthority = new(); }
        } else if (_ownedRazorSource != null && _ownedTarget != null) {
            _uiSourceAuthority = new UiSourceRazorAuthority(_ownedRazorSource, _ownedTarget, _ownedRazorAddress!);
            await _uiSourceAuthority.AttachAsync(core);
        }
        BrowserPolicy.Apply(core);
        await _observations.AttachAsync(core);
        await core.AddScriptToExecuteOnDocumentCreatedAsync(_observations.Script);
        core.WebMessageReceived += OnConfidenceInteraction;
        if (!await EventRegistrationController.InstallAsync(core))
        {
            SetStatus("TRACE_STOPPED / EVENT_REGISTRY_DOCUMENT_START_INSTALL_FAILED");
            _loadedSetupTcs.TrySetResult(false);
            return;
        }

        core.NavigationStarting += OnNavigationStarting;
        core.NavigationCompleted += (_, _) => SyncNavigationState();
        core.HistoryChanged += (_, _) => SyncNavigationState();
        core.SourceChanged += (_, _) => SyncAddress();
        PopupHost.Attach(core, _environment, this);
        core.DownloadStarting += OnDownloadStarting;

        _interaction = new NextInteractionController(core)
        {
            DynamicDom = _dynamicDom, NetworkCausality = _networkCausality, BrowserCdp = _browserCdp, NavigationCdp = _navigationCdp, LiveSource = _liveSource,
            UiSourceTemplates = () => _client.GetUiSourceVerifierAsync(_liveSourceSnapshot),
            UiSourceAuthority = _uiSourceAuthority,
            LiveSourceAuthority = () => _client.HasToken ? _client.GetLiveSourceAuthorityAsync(_liveSourceSnapshot)
                : Task.FromResult(LiveSourceAuthoritySet.Unavailable("LIVE_SOURCE_SESSION_LOCKED"))
        };
        _interaction.Completed += outcome => Dispatcher.Invoke(() => OnInteractionCompleted(outcome));

        if (BeforeInitialNavigationAsync is not null)
        {
            await BeforeInitialNavigationAsync(core);
        }

        Web.Source = new Uri(InitialUrl ?? UrlPolicy.Blank);
        SyncAddress();
        if (IsObserveMode) Web.Focus();
        else TokenBox.Focus();
        _loadedSetupTcs.TrySetResult(true);
    }

    // ---------------------------------------------------------------- navigation

    private async void OnConfidenceInteraction(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (!_ready || !_client.HasToken || _interaction?.IsArmed == true) return;
        try
        {
            if (args.WebMessageAsJson.Length > 4096) return;
            using var doc = JsonDocument.Parse(args.WebMessageAsJson);
            var message = doc.RootElement;
            if (!message.TryGetProperty("source", out var source) || source.GetString() != "trace-map-interaction") return;
            var click = _observations.ReadClick(message, args.Source);
            if (click is null) return;
            var (page, selector, eventName, started, uiObserved, origin) = click;
            async Task<IReadOnlyList<ObservedRequest>> CollectAsync()
            {
                await Task.Delay((int)Math.Max(0, started + 2100 - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
                return eventName == "click" ? _observations.Requests(started, origin) : Array.Empty<ObservedRequest>();
            }
            var observation = CollectAsync();
            _confidenceActive = true;
            var generation = ++_confidenceGeneration;
            _interaction?.Disarm();
            SetArmed(false);
            MetaLine.Visibility = Visibility.Collapsed;
            ConfidenceRenderer.Render(EvidencePanel, ConfidenceView.Missing("TRACE_MAP_LOOKUP_PENDING"));
            var result = await _client.QueryConfidenceAsync(page, selector, eventName);
            var requests = await observation;
            var view = result.Evidence is { } json ? ConfidenceView.Parse(json) : ConfidenceView.Missing(result.Reason ?? "TRACE_MAP_UNAVAILABLE");
            view = BrowserObservation.Apply(view, uiObserved, requests);
            var summarySaved = eventName != "click" || await _client.RecordClickAsync(view,result.Evidence);
            if (generation != _confidenceGeneration || !_ready || !_client.HasToken) return;
            ConfidenceRenderer.Render(EvidencePanel, view);
            SetStatus($"GÜVEN ZİNCİRİ — {view.Label} ({view.Confidence:F3})" + (summarySaved ? "" : " — TIKLAMA_OZETI_YAZILAMADI"));
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException)
        { /* Unrelated page messages have no effect. */ }
    }

    private void OnBack(object sender, RoutedEventArgs e)
    {
        if (Web.CoreWebView2?.CanGoBack == true) Web.CoreWebView2.GoBack();
    }

    private void OnForward(object sender, RoutedEventArgs e)
    {
        if (Web.CoreWebView2?.CanGoForward == true) Web.CoreWebView2.GoForward();
    }

    private void OnReload(object sender, RoutedEventArgs e) => Web.CoreWebView2?.Reload();

    private void OnGo(object sender, RoutedEventArgs e) => Navigate(AddressBar.Text);

    private void OnAddressKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        Navigate(AddressBar.Text);
    }

    private void Navigate(string input)
    {
        var check = UrlPolicy.Check(input);
        if (!check.IsAllowed)
        {
            // V10 section 13: refused, not rewritten into something that would work.
            SetStatus(check.Decision == UrlDecision.BlockedScheme
                ? $"Adres reddedildi: {check.Reason}. Yalnizca http ve https acilabilir."
                : "Adres geçersiz.");
            return;
        }

        Web.CoreWebView2?.Navigate(check.Url!);
    }

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs args)
    {
        _ = CloseRuntimeWitnessAsync();
        ++_backendRenderGeneration;
        if (!_confidenceActive && !IsObserveMode) EvidenceRenderer.Clear(EvidencePanel);
        MetaLine.Visibility = Visibility.Collapsed;
        // The scheme policy also covers navigations the page starts, not just typed
        // ones. Cancelling an armed capture on navigation is handled by the
        // NextInteractionController itself (V10 section 8).
        if (!UrlPolicy.IsNavigationAllowed(args.Uri))
        {
            args.Cancel = true;
            SetStatus("Adres reddedildi: yalnizca http ve https acilabilir.");
        }
    }

    private void SyncNavigationState()
    {
        var core = Web.CoreWebView2;
        BackButton.IsEnabled = core?.CanGoBack == true;
        ForwardButton.IsEnabled = core?.CanGoForward == true;
    }

    private void SyncAddress()
    {
        var source = Web.CoreWebView2?.Source;
        if (string.IsNullOrEmpty(source) || source == UrlPolicy.Blank)
        {
            AddressBar.Text = string.Empty;
            return;
        }

        if (!AddressBar.IsKeyboardFocusWithin) AddressBar.Text = source;
    }

    private void OnDownloadStarting(object? sender, CoreWebView2DownloadStartingEventArgs args)
    {
        // V10 section 16: the pilot needs no download path, so there is not one.
        args.Cancel = true;
        args.Handled = true;
        SetStatus("DOWNLOAD_DISABLED_IN_TRACE_BROWSER");
    }

    // -------------------------------------------------------------------- token

    private void OnTokenKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter) return;
        e.Handled = true;
        OnUnlock(sender, e);
    }

    private async void OnUnlock(object sender, RoutedEventArgs e)
    {
        var token = TokenBox.Password;
        if (!TraceServerClient.IsWellFormedToken(token))
        {
            SetStatus("Anahtar geçersiz: 64 karakterlik TRACE anahtarı bekleniyor.");
            return;
        }

        UnlockButton.IsEnabled = false;
        var setupGeneration = ++_sessionSetupGeneration;
        var setupTimer = System.Diagnostics.Stopwatch.StartNew();
        SetServerState(false);
        _client.Unlock(token);

        // The visible box is cleared immediately; the token lives only in memory.
        TokenBox.Clear();

        var result = await _client.CheckReadyAsync();
        if (setupGeneration != _sessionSetupGeneration || !_client.HasToken) return;
        UnlockButton.IsEnabled = true;

        switch (result.Outcome)
        {
            case TraceOutcome.Ready:
                // READY also fences the asynchronous session registrations.
                // Otherwise the first arm races their authenticated re-proofs
                // and can navigate before its debugger collectors are installed.
                UnlockButton.IsEnabled = false;
                SetStatus("TRACE bağlantısı hazırlanıyor.");
                await RegisterDynamicDomAsync();
                if (setupGeneration != _sessionSetupGeneration || !_client.HasToken) return;
                await RegisterNetworkCausalityAsync();
                if (setupGeneration != _sessionSetupGeneration || !_client.HasToken) return;
                await RegisterParseInertAsync();
                if (setupGeneration != _sessionSetupGeneration || !_client.HasToken) return;
                LastSessionSetupMs = setupTimer.ElapsedMilliseconds;
                UnlockButton.IsEnabled = true;
                SetServerState(true);
                ConfidenceRenderer.Render(EvidencePanel, ConfidenceView.Missing("TRACE_MAP_WAITING_FOR_INTERACTION"));
                SetStatus("TRACE hazır. Uygulamada tıklayın; sağ panelde güven zinciri görünür.");
                break;

            case TraceOutcome.AuthRequired:
                _client.Lock();
                SetServerState(false);
                SetStatus("AUTH_REQUIRED: anahtar sunucu tarafindan kabul edilmedi.");
                break;

            case TraceOutcome.Unavailable:
                _client.Lock();
                SetServerState(false);
                SetStatus("TRACE_SERVER_UNAVAILABLE: 127.0.0.1:8082 yanit vermiyor.");
                break;

            default:
                _client.Lock();
                SetServerState(false);
                SetStatus("TRACE_STOPPED / " + (result.Reason ?? "TRACE_SERVER_REFUSED"));
                break;
        }
    }

    /// <summary>
    /// V12.7-A5: callsite breakpoints must exist before page scripts run, so they are
    /// installed when the session is unlocked, not when an interaction is armed. A
    /// page loaded earlier is covered from its next navigation; operations that ran
    /// before stay UNVERIFIED. A missing or refused set only leaves A5 UNVERIFIED.
    /// </summary>
    private async Task RegisterDynamicDomAsync()
    {
        if (Web.CoreWebView2 is not { } core) return;
        var (bindingsResult, bindings) = await _client.GetUiBindingsAsync();
        if (bindingsResult.Outcome != TraceOutcome.Ready) { _dynamicDom.Invalidate("A5_UI_BINDINGS_UNAVAILABLE"); return; }
        var set = await _client.GetDynamicDomOriginsAsync(bindings.SnapshotSha256);
        await _dynamicDom.RegisterAsync(core, set);
    }

    private async Task RegisterNetworkCausalityAsync()
    {
        if (Web.CoreWebView2 is not { } core) return;
        var (result, bindings) = await _client.GetUiBindingsAsync();
        if (result.Outcome != TraceOutcome.Ready) { _networkCausality.Invalidate("A6_UI_BINDINGS_UNAVAILABLE"); return; }
        var set = await _client.GetNetworkCausalityAsync(bindings.SnapshotSha256);
        await _networkCausality.RegisterAsync(core, set);
        // V12.7-A7: independent browser-native verification of A6 operations only.
        await _browserCdp.AttachAsync(core);
        await _navigationCdp.AttachAsync(core);
        // V12.7-A8: after A5/A6/A7 enabled the Debugger (their replays are unchanged). A page
        // loaded earlier has no complete A8 script catalog and stays UNVERIFIED until it navigates.
        await _liveSource.AttachAsync(core);
        await _uiSourceAuthority.AttachAsync(core);
    }

    private async Task RegisterParseInertAsync()
    {
        if (Web.CoreWebView2 is not { } core) return;
        if (_parseInertScript is { } previous) core.RemoveScriptToExecuteOnDocumentCreated(previous);
        _parseInertScript = null;
        var (result, bindings) = await _client.GetUiBindingsAsync();
        if (result.Outcome != TraceOutcome.Ready) return;
        if (await _client.GetParseInertPolicyAsync(bindings.SnapshotSha256) is { } policy)
            _parseInertScript = await ParseInertPolicy.InstallAsync(core, policy);
    }

    private void OnLock(object sender, RoutedEventArgs e)
    {
        _mvcSession?.Unbind();
        ++_sessionSetupGeneration;
        UnlockButton.IsEnabled = true;
        ++_confidenceGeneration;
        _confidenceActive = false;
        ++_backendRenderGeneration;
        if (_parseInertScript is { } script && Web.CoreWebView2 is { } core) core.RemoveScriptToExecuteOnDocumentCreated(script);
        _parseInertScript = null;
        // V10 section 6: locking clears the token from this process.
        _ = _dynamicDom.ClearAsync("A5_SESSION_LOCKED");
        _ = _networkCausality.ClearAsync("A6_SESSION_LOCKED");
        _client.Lock();
        _interaction?.Disarm();
        SetServerState(false);
        EvidenceRenderer.Clear(EvidencePanel);
        MetaLine.Visibility = Visibility.Collapsed;
        SetStatus("Kilitlendi. Anahtar bellekten silindi.");
    }

    // --------------------------------------------------------- next interaction

    private async void OnNextInteraction(object sender, RoutedEventArgs e)
        => await ArmNextInteractionAsync();

    // Explicit native-navigation mode uses exactly the production session and
    // source gates. The kind selects an observer; it supplies no evidence.
    public Task ArmNavigationAsync(string kind) => kind is "LINK_NAV" or "FORM_NATIVE" or "JS_LOCATION"
        ? ArmNextInteractionAsync(kind) : Task.CompletedTask;

    // Native measurement callers await the same arm transaction as the button.
    // Completion is a decision; a failed installation must not start another wait.
    public Task ArmInteractionAsync() => ArmNextInteractionAsync();

    private async Task ArmNextInteractionAsync(string? navigationKind = null)
    {
        LastArmTimingsMs.Clear();
        var armPhase = System.Diagnostics.Stopwatch.StartNew();
        ++_confidenceGeneration;
        _confidenceActive = false;
        ++_backendRenderGeneration;
        if (_interaction is null) return;
        if (!_ready || !_client.HasToken)
        {
            SetStatus("TRACE_STOPPED / LIVE_SESSION_NOT_BOUND");
            return;
        }

        if (_interaction.IsArmed)
        {
            _interaction.Disarm();
            SetArmed(false);
            SetStatus("Next interaction iptal edildi.");
            return;
        }

        EvidenceRenderer.Clear(EvidencePanel);
        MetaLine.Visibility = Visibility.Collapsed;

        // BANK HOTFIX 010: runtime locators for server-rendered UI; a stopped server
        // (e.g. source changed after snapshot) blocks arming instead of guessing.
        var (bindingsResult, bindings, templateOrigins, attributeOrigins) = await _client.GetArmInputsAsync();
        LastArmTimingsMs["bindings"] = armPhase.ElapsedMilliseconds;
        armPhase.Restart();
        if (!_ready || !_client.HasToken)
        {
            SetStatus("TRACE_STOPPED / LIVE_SESSION_NOT_BOUND");
            return;
        }
        if (bindingsResult.Outcome != TraceOutcome.Ready)
        {
            SetStatus(bindingsResult.Outcome switch
            {
                TraceOutcome.AuthRequired => "AUTH_REQUIRED: anahtar gerekli.",
                TraceOutcome.Unavailable => "TRACE_SERVER_UNAVAILABLE",
                _ => "TRACE_STOPPED / " + (bindingsResult.Reason ?? "UNKNOWN")
            });
            return;
        }

        // V12.7-A3: template origin candidates of the same server snapshot. A missing
        // or refused set never blocks arming; it keeps TEMPLATE BINDING UNVERIFIED.
        // A3/A4 inner sets have been independently validated in the same response.

        // V12.7-A5: callsite authority only for the snapshot this arm is bound to.
        if (_dynamicDom.Set is { } dynamicSet && dynamicSet.SnapshotSha256 != bindings.SnapshotSha256) _dynamicDom.Invalidate("A5_SNAPSHOT_CHANGED");
        if (_networkCausality.Set is { } networkSet && networkSet.SnapshotSha256 != bindings.SnapshotSha256) _networkCausality.Invalidate("A6_SNAPSHOT_CHANGED");

        var registry = await EventRegistrationController.ReadSummaryAsync(Web.CoreWebView2);
        LastArmTimingsMs["registry"] = armPhase.ElapsedMilliseconds;
        armPhase.Restart();
        await OpenRuntimeWitnessAsync();
        LastArmTimingsMs["bridge"] = armPhase.ElapsedMilliseconds;
        armPhase.Restart();
        _liveSourceSnapshot = bindings.SnapshotSha256;
        var state = await _interaction.ArmAsync(bindings, templateOrigins: templateOrigins, attributeOrigins: attributeOrigins,
            eventType: navigationKind == "FORM_NATIVE" ? "submit" : navigationKind == "LINK_NAV" ? "click" : "interaction", navKind: navigationKind);
        LastArmTimingsMs["capture"] = armPhase.ElapsedMilliseconds;
        if (!_ready || !_client.HasToken)
        {
            _interaction.Disarm();
            SetStatus("TRACE_STOPPED / LIVE_SESSION_NOT_BOUND");
            return;
        }
        switch (state)
        {
            case ArmState.Armed:
                SetArmed(true);
                SetStatus($"ARMED: uygulamada tek bir gerçek tıklama yapin (30 saniye)." +
                    $" EVENT REGISTRY: {registry.Completeness}, {registry.Registrations} kayit, {registry.Frames} cerceve.");
                break;

            case ArmState.UnsupportedFrameContext:
                SetStatus("TRACE_STOPPED / LIVE_UNSUPPORTED_FRAME_ORIGIN");
                break;

            case ArmState.BridgeNotConnected:
                SetStatus("TRACE_STOPPED / LIVE_BROWSER_BRIDGE_NOT_CONNECTED");
                break;

            case ArmState.ListenerNotAttached:
                SetStatus("TRACE_STOPPED / LIVE_DOM_LISTENER_NOT_ATTACHED");
                break;

            default:
                SetStatus("TRACE_STOPPED / LIVE_PAGE_CONNECTOR_NOT_INJECTED");
                break;
        }
    }

    private async void OnInteractionCompleted(InteractionOutcome outcome)
    {
        if (_confidenceActive) return;
        var startedTimestamp = outcome.StartedTimestamp != 0 ? outcome.StartedTimestamp : System.Diagnostics.Stopwatch.GetTimestamp();
        var generation = ++_backendRenderGeneration;
        SetArmed(false);
        EvidenceRenderer.Clear(EvidencePanel);
        MetaLine.Visibility = Visibility.Collapsed;
        if (outcome.Status is not (InteractionOutcome.Captured or InteractionOutcome.Observed))
        {
            SetStatus("TRACE_STOPPED / " + (outcome.Reason ?? "UNKNOWN") + Environment.NewLine + InteractionReport.Describe(outcome));
            return;
        }
        var set = _networkCausality.Set;
        var productController = _runtimeWitness != null && _interaction?.LastAuthority is { } authority
            ? await _runtimeWitness.ReadControllerAsync(authority, _client.GetRuntimeWitnessBrowserLaunchAsync) : null;
        if (generation != _backendRenderGeneration || !_ready || !_client.HasToken) return;
        var selected = BackendInteractionBinding.Select(outcome, set, _networkCausality.State == "READY");
        TraceResult result;
        if (selected.Operation is null || selected.Site is null)
        {
            // Zero A6-confirmed operations: do not query any backend graph.
            result = PilotTraceResultBuilder.BuildCurrent(null, outcome, set, _networkCausality.State == "READY");
        }
        else
        {
            SetStatus("Kanit sorgulaniyor...");
            var query = await _client.QueryBackendInteractionAsync(selected.Site.Id);
            if (generation != _backendRenderGeneration || !_ready || !_client.HasToken)
            {
                // Completion was superseded/locked before rendering. Record no confirmed card,
                // and no inferred cancellation cause; never reuse another interaction's view.
                _sessionJournal.Append(outcome, null, null, startedTimestamp);
                return;
            }
            result = query.Outcome == TraceOutcome.Slice
                ? PilotTraceResultBuilder.BuildCurrent(query.Evidence, outcome, _networkCausality.Set, _networkCausality.State == "READY")
                : PilotTraceResultBuilder.ComposeSource(BackendInteractionBinding.Stopped(query.Reason ?? BackendInteractionStatus.Required), outcome);
        }
        var refreshed = _interaction is { } current ? await current.RevalidateUiSourceAsync(outcome) : outcome;
        if (generation != _backendRenderGeneration || !_ready || !_client.HasToken)
        {
            _sessionJournal.Append(outcome, null, null, startedTimestamp);
            return;
        }
        if (!ReferenceEquals(refreshed, outcome))
        {
            outcome = refreshed;
            result = PilotTraceResultBuilder.ComposeSource(new TraceResult { Level = result.Level, StopReason = result.StopReason,
                CommitLabel = result.CommitLabel, Nodes = result.Nodes, Edges = result.Edges,
                StaticGraphLevel = result.StaticGraphLevel, StaticStopReason = result.StaticStopReason }, outcome);
        }
        if (productController?.State == "CONFIRMED") {
            // This independent WEB invocation does not claim Refit/API/table
            // reachability or promote the existing static backend tail.
            var controller = System.Text.Json.JsonSerializer.SerializeToElement(new {
                type = "CONTROLLER", verificationState = "CONFIRMED", role = "WEB", file = productController.Document,
                controller = productController.Controller, action = productController.Action, httpMethod = productController.HttpMethod,
                identity = productController.Mvid.ToString("D") + ":" + productController.Token.ToString("x8"),
                sourceHash = productController.Hash, sourceStart = productController.Start, sourceLength = productController.Length
            });
            result = new TraceResult { Level = result.Level, StopReason = result.StopReason, CommitLabel = result.CommitLabel,
                Nodes = [.. result.Nodes, controller], Edges = [.. result.Edges, System.Text.Json.JsonSerializer.SerializeToElement(new {
                    type = "RUNTIME_CONTROLLER_WEB", verificationState = "CONFIRMED" })],
                StaticGraphLevel = result.StaticGraphLevel, StaticStopReason = result.StaticStopReason };
        }
        var view = EvidenceView.Build(result, outcome.Tag, outcome.TraceId);
        EvidenceRenderer.Render(EvidencePanel, view);
        MetaLine.Text = $"{view.MetaTag}  {view.MetaId}  {view.MetaCommit}";
        MetaLine.Visibility = Visibility.Visible;
        var staticChain = BackendInteractionBinding.DescribeStatic(result);
        SetStatus(view.StatusLevel + " / " + view.StatusReason + (staticChain.Length > 0 ? Environment.NewLine + staticChain : string.Empty) +
            Environment.NewLine + InteractionReport.Describe(outcome));
        _sessionJournal.Append(outcome, view, result, startedTimestamp);
    }
    // -------------------------------------------------------------------- state

    private void SetServerState(bool ready)
    {
        _ready = ready;
        ServerStatus.Text = ready ? "READY" : "DISCONNECTED";
        ServerBadge.Background = ready
            ? new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(0x15, 0x7F, 0x3C))
            : new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(0x4B, 0x55, 0x63));

        LockButton.IsEnabled = ready;
        NextInteractionButton.IsEnabled = ready;
    }

    private void SetArmed(bool armed)
    {
        NextInteractionButton.Content = armed ? "ARMED - IPTAL ET" : "TRACE NEXT INTERACTION";
        NextInteractionButton.IsEnabled = _ready;
    }

    private void SetStatus(string message) => StatusLine.Text = message;

    internal void RenderObservedView(EvidenceView view, string statusMessage)
    {
        ServerStatus.Text = "GÖZLEM AKTİF";
        ServerBadge.Background = new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(0x0D, 0x74, 0x52));
        EvidenceRenderer.Render(EvidencePanel, view);
        if (view.SummaryCard is not null)
        {
            TokenBorder.Visibility = Visibility.Collapsed;
            StatusBorder.Visibility = Visibility.Collapsed;
            MetaLine.Visibility = Visibility.Collapsed;
        }
        else
        {
            TokenBorder.Visibility = Visibility.Collapsed;
            StatusBorder.Visibility = Visibility.Visible;
            MetaLine.Text = $"{view.MetaTag}  {view.MetaId}  {view.MetaCommit}";
            MetaLine.Visibility = Visibility.Visible;
            StatusLine.Text = statusMessage;
        }
    }

    private async void OnClosed(object? sender, EventArgs e)
    {
        ++_sessionSetupGeneration;
        await CloseRuntimeWitnessAsync();
        _uiSourceAuthority.Dispose();
        _mvcSession?.Dispose();
        _ownedTarget?.Dispose();
        _interaction?.Dispose();
        _client.Dispose();
        Web.Dispose();
    }
}
