using System.Globalization;
using System.Text.RegularExpressions;

namespace Trace.Browser.Trace;

/// <summary>V12.7 NAV (Yol 3): status of one navigation-causality claim. The host
/// decides every fact itself from the authenticated witness record; the witness
/// decision (JS) is never authority.</summary>
internal static class NavigationStatus
{
    public const string Confirmed = "NAVIGATION_CAUSALITY_CONFIRMED";
    public const string NoFact = "UNVERIFIED_NAV_NO_FACT";
    public const string Interaction = "UNVERIFIED_NAV_INTERACTION_REQUIRED";
    public const string Gap = "UNVERIFIED_NAV_STREAM_GAP";
    public const string Limit = "UNVERIFIED_NAV_EVIDENCE_LIMIT";
    public const string Generation = "UNVERIFIED_NAV_DOCUMENT_GENERATION";
    public const string Witness = "UNVERIFIED_NAV_WITNESS_DISCONTINUITY";
    public const string Shadow = "UNVERIFIED_NAV_SHADOW_DOM";
    public const string Frame = "UNVERIFIED_NAV_FRAME_UNSUPPORTED";
    public const string Trust = "UNVERIFIED_NAV_TRUST_REQUIRED";
    public const string Epoch = "UNVERIFIED_NAV_EPOCH_CHANGED";
    public const string Cancelled = "UNVERIFIED_NAV_DEFAULT_ACTION_CANCELLED";
    public const string Tamper = "UNVERIFIED_NAV_HREF_TAMPERED";
    public const string Target = "UNVERIFIED_NAV_TARGET_UNSUPPORTED";
    public const string Download = "UNVERIFIED_NAV_DOWNLOAD_UNSUPPORTED";
    public const string CrossOrigin = "UNVERIFIED_NAV_CROSS_ORIGIN";
    public const string HashOnly = "UNVERIFIED_NAV_HASH_ONLY";
    public const string Method = "UNVERIFIED_NAV_METHOD_UNSUPPORTED";
    public const string Enctype = "UNVERIFIED_NAV_ENCTYPE_UNSUPPORTED";
    public const string Submitter = "UNVERIFIED_NAV_SUBMITTER_MISMATCH";
    public const string Implicit = "UNVERIFIED_NAV_IMPLICIT_SUBMIT_AMBIGUOUS";
    public const string Route = "UNVERIFIED_NAV_ROUTE_UNSAFE";
    public const string Ambiguous = "UNVERIFIED_NAV_AMBIGUOUS";
    public const string Malformed = "UNVERIFIED_NAV_MALFORMED";
    public const string NoGo = "NO_GO_DEFAULT_NAVIGATION_AUTHORITY";
}

/// <summary>One authenticated witness record reduced to flat, bounded facts. No raw
/// URL, query, fragment, body or form value is retained: the path is a validated
/// safe route and the submitter value survives only as a keyed digest.</summary>
internal sealed record NavigationRawFact(string Kind,
    bool? Trusted, bool? Prevented, bool? WitnessComplete, bool? ShadowClosed, bool? TopFrame, bool? Ambiguous, bool? EpochStable,
    string? HrefPath, bool? HrefTampered, bool? TargetOk, bool? Download, bool? LinkCrossOrigin, bool? HashOnly,
    string? ActionPath, string? Method, bool? EnctypeOk, bool? FormTargetOk, bool? FormCrossOrigin,
    bool? SubmitterPresent, bool? SameForm, bool? Disabled, string? FormMethod, bool? FormEnctypeOk, string? FormActionPath,
    bool? FormActionCrossOrigin, int ImplicitCount, string? SubmitterName, string? SubmitterValueDigest,
    string? NativeGesture = null, bool? NativeDefaultAction = null, bool? NativeFormStable = null);

internal sealed record NativeFormRootEvidence(string InteractionId, string DocumentGeneration, string Gesture,
    bool DefaultAction, bool FormStable);

/// <summary>The host's decision on one witness record.</summary>
internal sealed record NavigationFact(string FactId, int Sequence, string Status, string? Kind, string? Method, string? Path,
    string? SubmitterName, string? SubmitterValueDigest)
{
    [System.Text.Json.Serialization.JsonIgnore]
    internal NavigationJsSite? JsSite { get; init; }
    public NativeFormRootEvidence? NativeRoot { get; internal init; }
    public string? InlineHandlerScript => Status == NavigationStatus.Confirmed && Kind == "JS_LOCATION" && JsSite is not null
        ? NavigationCdpVerifier.BrowserIdentity("script", JsSite.Script) : null;
}

internal sealed record NavigationCausalityEvidence(string State, string Reason, string? InteractionId, string? DocumentGeneration,
    IReadOnlyList<NavigationFact> Facts)
{
    public int ConfirmedCount => Facts.Count(item => item.Status == NavigationStatus.Confirmed);
    public static NavigationCausalityEvidence Unavailable(string reason) => new("UNVERIFIED", reason, null, null, []);

    // Capture FACTs are provisional. A missed/borrowed cancellation hook cannot
    // publish CONFIRMED unless the browser independently proves the native action.
    public NavigationCausalityEvidence BindBrowser(NavigationCdpEvidence browser)
    {
        if (State != "CONFIRMED") return this;
        var facts = Facts.Select(fact => {
            if (fact.Status != NavigationStatus.Confirmed) return fact;
            if (fact.Kind == "FORM_NATIVE" && !HasNativeRoot(fact)) return fact with { Status = NavigationCdpStatus.NativeRootRequired,
                Method = null, Path = null, SubmitterName = null, SubmitterValueDigest = null };
            var matches = browser.Verifications.Where(v => v.FactId == fact.FactId).ToArray();
            if (browser.State == "VERIFIED" && browser.InteractionId == InteractionId && browser.DocumentGeneration == DocumentGeneration &&
                matches.Length == 1 && matches[0] is { Status: NavigationCdpStatus.Verified, BrowserRequest: not null, BrowserFrame: not null, BrowserLoader: not null } &&
                (fact.Kind != "JS_LOCATION" || fact.InlineHandlerScript is not null && matches[0].BrowserScript == fact.InlineHandlerScript)) return fact;
            var reason = matches.Length > 1 ? NavigationCdpStatus.Ambiguous : matches.FirstOrDefault()?.Status ?? browser.Reason;
            if (reason == NavigationCdpStatus.Verified) reason = NavigationCdpStatus.Unavailable;
            return fact with { Status = reason, Method = null, Path = null, SubmitterName = null, SubmitterValueDigest = null };
        }).ToArray();
        var confirmed = facts.All(f => f.Status == NavigationStatus.Confirmed);
        return this with { State = confirmed ? "CONFIRMED" : "UNVERIFIED", Reason = confirmed ? NavigationStatus.Confirmed : facts.First(f => f.Status != NavigationStatus.Confirmed).Status, Facts = facts };
    }

    internal bool HasNativeRoot(NavigationFact fact) => fact.NativeRoot is { DefaultAction: true, FormStable: true } root &&
        root.Gesture is "click" or "Enter" && root.InteractionId == InteractionId && root.DocumentGeneration == DocumentGeneration;
}

/// <summary>
/// Pure host grammar for one navigation fact. Mirrors the supported first-slice
/// grammar (LINK_NAV / FORM_NATIVE); anything missing, ambiguous or unsupported is
/// fail-closed. Returns CONFIRMED only with a validated method and safe path.
/// </summary>
internal static class NavigationCausalityGrammar
{
    private static readonly Regex SafePath = new("^/(?:[A-Za-z][A-Za-z0-9._~-]{0,127})(?:/[A-Za-z0-9][A-Za-z0-9._~-]{0,127})*/?$", RegexOptions.CultureInvariant);

    public static (string Status, string? Method, string? Path) Decide(NavigationRawFact fact)
    {
        if (new[] { fact.Trusted, fact.Prevented, fact.WitnessComplete, fact.ShadowClosed,
            fact.TopFrame, fact.Ambiguous, fact.EpochStable }.Any(value => value is null))
            return (NavigationStatus.Malformed, null, null);
        if (fact.WitnessComplete != true) return (NavigationStatus.Witness, null, null);
        if (fact.ShadowClosed == true) return (NavigationStatus.Shadow, null, null);
        if (fact.Ambiguous == true) return (NavigationStatus.Ambiguous, null, null);
        if (fact.TopFrame != true) return (NavigationStatus.Frame, null, null);
        if (fact.Trusted != true) return (NavigationStatus.Trust, null, null);
        if (fact.EpochStable != true) return (NavigationStatus.Epoch, null, null);
        if (fact.Prevented is not false) return (NavigationStatus.Cancelled, null, null);
        return fact.Kind == "LINK_NAV" ? DecideLink(fact) : fact.Kind == "FORM_NATIVE" ? DecideForm(fact) : (NavigationStatus.Malformed, null, null);
    }

    private static (string, string?, string?) DecideLink(NavigationRawFact fact)
    {
        if (new[] { fact.TargetOk, fact.Download, fact.LinkCrossOrigin, fact.HashOnly, fact.HrefTampered }.Any(value => value is null))
            return (NavigationStatus.Malformed, null, null);
        if (fact.TargetOk != true) return (NavigationStatus.Target, null, null);
        if (fact.Download == true) return (NavigationStatus.Download, null, null);
        if (fact.LinkCrossOrigin == true) return (NavigationStatus.CrossOrigin, null, null);
        if (fact.HashOnly == true) return (NavigationStatus.HashOnly, null, null);
        if (fact.HrefTampered == true) return (NavigationStatus.Tamper, null, null);
        if (fact.HrefPath is null || !SafePath.IsMatch(fact.HrefPath)) return (NavigationStatus.Route, null, null);
        return (NavigationStatus.Confirmed, "GET", fact.HrefPath);
    }

    private static (string, string?, string?) DecideForm(NavigationRawFact fact)
    {
        if (new[] { fact.EnctypeOk, fact.FormTargetOk, fact.FormCrossOrigin, fact.SubmitterPresent }.Any(value => value is null))
            return (NavigationStatus.Malformed, null, null);
        if (fact.EnctypeOk != true) return (NavigationStatus.Enctype, null, null);
        if (fact.FormTargetOk != true) return (NavigationStatus.Target, null, null);
        if (fact.FormCrossOrigin == true) return (NavigationStatus.CrossOrigin, null, null);
        if (fact.ActionPath is null || !SafePath.IsMatch(fact.ActionPath)) return (NavigationStatus.Route, null, null);
        if (!TryMethod(fact.Method, out var method, out var unsupported)) return (unsupported ? NavigationStatus.Method : NavigationStatus.Route, null, null);
        var path = fact.ActionPath;
        if (fact.SubmitterPresent == true)
        {
            if (new[] { fact.SameForm, fact.Disabled, fact.FormEnctypeOk, fact.FormActionCrossOrigin }.Any(value => value is null))
                return (NavigationStatus.Malformed, null, null);
            if (fact.SameForm is not true || fact.Disabled is not false) return (NavigationStatus.Submitter, null, null);
            if (fact.FormEnctypeOk != true) return (NavigationStatus.Enctype, null, null);
            if (fact.FormActionCrossOrigin == true) return (NavigationStatus.CrossOrigin, null, null);
            if (fact.FormMethod is not null)
            {
                if (!TryMethod(fact.FormMethod, out var overrideMethod, out var overrideUnsupported))
                    return (overrideUnsupported ? NavigationStatus.Method : NavigationStatus.Route, null, null);
                method = overrideMethod;
            }
            if (fact.FormActionPath is not null)
            {
                if (!SafePath.IsMatch(fact.FormActionPath)) return (NavigationStatus.Route, null, null);
                path = fact.FormActionPath;
            }
        }
        else if (fact.SubmitterPresent is not false || fact.ImplicitCount != 1)
        {
            return (NavigationStatus.Implicit, null, null);
        }
        return (NavigationStatus.Confirmed, method, path);
    }

    // A null method is absent (GET by default); "!" is an unsupported method token.
    private static bool TryMethod(string? value, out string method, out bool unsupported)
    {
        unsupported = false;
        if (value is null) { method = "GET"; return true; }
        if (value is "GET" or "POST") { method = value; return true; }
        method = "";
        unsupported = true;
        return false;
    }
}

/// <summary>
/// Authenticated, gap-free TRACEN2 stream of host-authorised navigation witness
/// records. Same header, authentication and bounds discipline as TRACET6: only the
/// arm's own key makes a message ours, a broken frame refuses the whole stream, and
/// the page can never supply authority.
/// </summary>
internal sealed class NavigationCausalityStream(ExecutionAuthority authority)
{
    internal NavigationJsStream Js { get; } = new(authority);
    internal bool BelongsTo(ExecutionAuthority candidate) => ReferenceEquals(authority, candidate);
    public const string Prefix = "TRACEN2|";
    public const int FieldCount = 29;
    private enum Phase { Start, Begin, Fact, Cancelled, End }
    private readonly List<(int Sequence, NavigationRawFact Fact)> _facts = [];
    private readonly List<string> _bodies = [];
    internal IReadOnlyList<string> Bodies => _bodies;
    private int _sequence;
    private int _expectedCount = -1;
    private string? _kind;
    private bool _overflow;
    private bool _cancelled;
    private Phase _phase = Phase.Start;
    private string? _violation;

    public bool OnMessage(string message)
    {
        if (message.StartsWith(NavigationJsStream.Prefix, StringComparison.Ordinal)) return Js.OnMessage(message);
        if (!message.StartsWith(Prefix, StringComparison.Ordinal)) return false;
        if (message.Length > 4096 || _sequence >= 64)
        {
            _violation ??= NavigationStatus.Limit;
            return true;
        }
        if (_violation is not null) return true;
        try
        {
            var p = message.Split('|');
            var (document, epoch) = authority.AckIdentity;
            if (p.Length < 8 || p[1] != authority.ArmId || p[2] != authority.ArmKeyForScript || p[3] != document ||
                int.Parse(p[4], CultureInfo.InvariantCulture) != epoch || int.Parse(p[5], CultureInfo.InvariantCulture) != _sequence + 1)
                throw new FormatException();
            _sequence++;
            var body = p[6];
            if (body == "BEGIN" && _phase == Phase.Start && p.Length == 10)
            {
                _expectedCount = int.Parse(p[8], CultureInfo.InvariantCulture);
                _overflow = p[9] == "1";
                if ((p[7] != "LINK_NAV" && p[7] != "FORM_NATIVE") || _expectedCount is < 0 or > 1 || p[9] is not ("0" or "1"))
                    throw new FormatException();
                _kind = p[7];
                _phase = Phase.Begin;
            }
            else if (body == "FACT" && _phase == Phase.Begin && (p.Length == FieldCount + 7 || p.Length == FieldCount + 10) && _facts.Count < _expectedCount)
            {
                var fact = ParseFact(p);
                if (fact.Kind != _kind) throw new FormatException();
                _facts.Add((_facts.Count + 1, fact));
                _phase = Phase.Fact;
            }
            else if (body == "CANCEL" && (_phase is Phase.Fact or Phase.End) && p.Length == 8 && p[7] is "LINK_NAV" or "FORM_NATIVE")
            {
                if (p[7] != _kind) throw new FormatException();
                _cancelled = true;
                _phase = Phase.Cancelled;
            }
            else if (body == "END" && p.Length == 8 && int.Parse(p[7], CultureInfo.InvariantCulture) == _facts.Count &&
                     _facts.Count == _expectedCount && (_phase is Phase.Begin or Phase.Fact or Phase.Cancelled))
            {
                _phase = Phase.End;
            }
            else throw new FormatException();
            _bodies.Add(string.Join('|', p.Skip(6)));
        }
        catch { _violation ??= NavigationStatus.Gap; }
        return true;
    }

    private static NavigationRawFact ParseFact(string[] p)
    {
        // p[6] = "FACT"; fields start at p[7].
        string F(int index) => p[7 + index];
        bool? B(int index)
        {
            // Unused fields are '-'; a boolean that is present must be 0 or 1.
            var value = F(index);
            if (value == "-") return null;
            if (value is not ("0" or "1")) throw new FormatException();
            return value == "1";
        }
        string? Path(int index)
        {
            var value = F(index);
            return value == "-" ? null : value;
        }
        string? Method(int index)
        {
            var value = F(index);
            if (value == "-") return null;
            if (value == "!") return "!";
            if (value is "GET" or "POST") return value;
            throw new FormatException();
        }
        var kind = F(0);
        if (kind is not ("LINK_NAV" or "FORM_NATIVE")) throw new FormatException();
        var implicitText = F(26);
        // Unknown count remains absent; no truthy/default conversion can make it 1.
        var implicitCount = implicitText == "-" ? -1 : int.Parse(implicitText, NumberStyles.None, CultureInfo.InvariantCulture);
        if (implicitCount is < -1 or > 10000) throw new FormatException();
        var name = F(27) == "-" ? null : F(27);
        if (name is { Length: > 64 }) throw new FormatException();
        var digest = F(28) == "-" ? null : F(28);
        if (digest is not null && !Regex.IsMatch(digest, "^[a-f0-9]{64}$")) throw new FormatException();
        return new NavigationRawFact(kind, B(1), B(2), B(3), B(4), B(5), B(6), B(7),
            Path(8), B(9), B(10), B(11), B(12), B(13),
            Path(14), Method(15), B(16), B(17), B(18), B(19), B(20), B(21), Method(22), B(23), Path(24), B(25),
            implicitCount, name, digest, p.Length == FieldCount + 10 ? F(29) : null,
            p.Length == FieldCount + 10 ? B(30) : null, p.Length == FieldCount + 10 ? B(31) : null);
    }

    public NavigationCausalityEvidence Evaluate(ExecutionProvenance execution)
    {
        if (Js.Enabled) return Js.Evaluate();
        if (_violation is not null) return NavigationCausalityEvidence.Unavailable(_violation);
        if (_phase is not (Phase.End or Phase.Cancelled)) return NavigationCausalityEvidence.Unavailable(NavigationStatus.Gap);
        if (_overflow) return NavigationCausalityEvidence.Unavailable(NavigationStatus.Limit);
        if (authority.BoundRoot is null ||
            (_facts.All(item => item.Fact.Kind == "FORM_NATIVE")
                ? !authority.HasAuthoritativeNativeRoot
                : execution.RuntimeHandlerExecution != ExecutionProvenance.Confirmed))
            return NavigationCausalityEvidence.Unavailable(NavigationStatus.Interaction);
        if (_facts.Any(item => item.Fact.Kind == "FORM_NATIVE" ? authority.BoundEventType != "submit" : authority.BoundEventType != "click"))
            return NavigationCausalityEvidence.Unavailable(NavigationStatus.Interaction);
        var (document, epoch) = authority.AckIdentity;
        if (document is null) return NavigationCausalityEvidence.Unavailable(NavigationStatus.Generation);
        var results = new List<NavigationFact>();
        foreach (var (sequence, raw) in _facts)
        {
            var effective = _cancelled ? raw with { Prevented = true } : raw;
            var (status, method, path) = NavigationCausalityGrammar.Decide(effective);
            results.Add(new NavigationFact(authority.ArmId + ":" + sequence.ToString(CultureInfo.InvariantCulture), sequence, status,
                status == NavigationStatus.Confirmed ? effective.Kind : null, method, path,
                status == NavigationStatus.Confirmed ? effective.SubmitterName : null,
                status == NavigationStatus.Confirmed ? effective.SubmitterValueDigest : null) {
                NativeRoot = status == NavigationStatus.Confirmed && effective.Kind == "FORM_NATIVE" &&
                    effective.NativeGesture is "click" or "Enter" && effective.NativeDefaultAction == true && effective.NativeFormStable == true &&
                    authority.HasAuthoritativeNativeRoot
                    ? new NativeFormRootEvidence(authority.ArmId, document + ":" + epoch.ToString(CultureInfo.InvariantCulture),
                        effective.NativeGesture, true, true) : null
            });
        }
        var confirmed = results.Any(item => item.Status == NavigationStatus.Confirmed);
        return new NavigationCausalityEvidence(confirmed ? "CONFIRMED" : "UNVERIFIED",
            results.Count == 0 ? NavigationStatus.NoFact : results.FirstOrDefault(item => item.Status != NavigationStatus.Confirmed)?.Status ?? NavigationStatus.Confirmed,
            authority.ArmId, document + ":" + epoch.ToString(CultureInfo.InvariantCulture), results);
    }
}
