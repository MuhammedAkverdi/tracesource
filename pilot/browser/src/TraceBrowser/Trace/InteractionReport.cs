namespace Trace.Browser.Trace;

/// <summary>
/// BANK V12.6: the operator summary of one captured interaction without a proven
/// traceId. Three facts are reported separately and never merged:
///
///   LIVE INTERACTION         one trusted click was observed in the page;
///   STATIC STRUCTURAL MATCH  the actionable element matches exactly one analyzed
///                            view locator and is unique in the live document;
///   DEPLOYED BUILD AUTHORITY the deployed HTML came from the analyzed snapshot.
///
/// TRACE has no deployment attestation for server-rendered HTML, so the last fact
/// is UNVERIFIED and the final source chain is UNVERIFIED even when the structural
/// match is CONFIRMED. A structural match is kept, never promoted.
///
/// V12.7-A2 adds runtime execution facts, reported separately again: raw
/// interaction, runtime registration, runtime handler execution, jQuery dispatch,
/// application handler and source authority. Runtime execution is not source
/// confirmation; jQuery dispatch and application handler stay UNVERIFIED in A2.
///
/// V12.7-A3 adds TEMPLATE BINDING: the source template span of the bound runtime
/// node, decided by <see cref="TemplateOriginStream"/> against the analyzed snapshot
/// only. Whether the deployed application runs that snapshot is A8's question, so
/// the A3 source authority stays UNVERIFIED / DEFERRED_TO_A8.
///
/// V12.7-A4 adds DYNAMIC ATTRIBUTE: for each attribute of the A3-anchored node,
/// the exact source attribute definition/expression that produced it
/// (<see cref="DynamicAttributeStream"/>). It is attribute source-expression
/// origin only: APPLICATION DATA ORIGIN is never claimed and the A4 source
/// authority stays UNVERIFIED / DEFERRED_TO_A8.
///
/// V12.7-A5 adds DYNAMIC DOM: for a node JavaScript created, cloned, parsed from
/// dynamic HTML, imported or moved, the exact DOM operation instance and analyzed
/// source callsite that produced or established it (<see cref="DynamicDomStream"/>).
/// HTML DATA ORIGIN, attribute source provenance and APPLICATION DATA ORIGIN are
/// never claimed, and the A5 source authority stays UNVERIFIED / DEFERRED_TO_A8.
///
/// V12.7-A7 adds BROWSER CDP VERIFICATION: for each A6 operation, whether the
/// browser's own Network.requestWillBeSent independently shows that request
/// initiation at the same callsite (<see cref="BrowserCdpVerifier"/>). It is a
/// second opinion on an A6 CONFIRMED operation only; it never replaces or upgrades
/// A6, and it claims no wire transfer, server receipt or response.
///
/// V12.7-A8 adds LIVE SOURCE AUTHORITY: for each predecessor-confirmed exact callsite
/// (A6 operation, A5 origin/placement), whether the live V8 script that owns its
/// analyzed URL path runs exactly the text of the pinned snapshot file
/// (<see cref="LiveSourceVerifier"/>). It never changes an A1-A7 status; deployment,
/// build, source maps, server-rendered templates and the backend are not claimed.
/// </summary>
internal static class InteractionReport
{
    public const string BuildIdUnavailable = "LIVE_STATIC_BUILD_ID_UNAVAILABLE";
    public const string BuildIdUnattested = "LIVE_STATIC_BUILD_ID_UNATTESTED";

    public const string ExecutionUnavailable = "EXECUTION_REPORT_UNAVAILABLE";

    public sealed record Facts(string LiveInteraction, string StructuralMatch, string? StructuralReason,
        string BuildAuthority, string BuildReason, string SourceChain,
        string RawInteraction = "CONFIRMED", bool Synthetic = true, string RuntimeRegistration = "UNVERIFIED",
        string RuntimeHandlerExecution = "UNVERIFIED", string JQueryDispatch = "UNVERIFIED",
        string ApplicationHandler = "UNVERIFIED", string SourceAuthority = "UNVERIFIED",
        string TemplateBinding = "UNVERIFIED", string TemplateStatus = global::Trace.Browser.Trace.TemplateOriginStatus.RuntimeEvidenceUnavailable,
        string TemplateSourceAuthority = "UNVERIFIED",
        string DynamicAttribute = "UNVERIFIED", string DynamicAttributeStatus = global::Trace.Browser.Trace.DynamicAttributeStatus.RuntimeEvidenceUnavailable,
        string DynamicAttributeSourceAuthority = "UNVERIFIED", string ApplicationDataOrigin = global::Trace.Browser.Trace.DynamicAttributeStatus.ApplicationDataNotClaimed,
        string DynamicDom = "UNVERIFIED", string DynamicDomStatus = global::Trace.Browser.Trace.DynamicDomStatus.RuntimeEvidenceUnavailable,
        string DynamicDomSourceAuthority = "UNVERIFIED", string HtmlDataOrigin = global::Trace.Browser.Trace.DynamicDomStatus.HtmlDataOriginNotClaimed,
        string NetworkCausality = "UNVERIFIED", string NetworkCausalityStatus = global::Trace.Browser.Trace.NetworkStatus.Operation,
        string BrowserCdp = "UNVERIFIED", string BrowserCdpStatus = global::Trace.Browser.Trace.BrowserCdpStatus.Unavailable,
        string LiveSource = "UNVERIFIED", string LiveSourceStatus = global::Trace.Browser.Trace.LiveSourceStatus.Unavailable);

    public static Facts Evaluate(InteractionOutcome outcome)
    {
        var structural = outcome.Structural;
        var proven = structural?.IsProven == true;
        // A page variable is not an attestation of what was deployed.
        var buildReason = outcome.Counters?.BuildIdentityPresent == true ? BuildIdUnattested : BuildIdUnavailable;
        var execution = outcome.Execution ?? ExecutionProvenance.Unavailable(ExecutionUnavailable);
        var origin = outcome.TemplateOrigin ?? TemplateOriginEvidence.Unavailable(TemplateOriginStatus.RuntimeEvidenceUnavailable);
        var sourceBinding = outcome.UiSource is { Confirmed: true, Receipt.MvcSource: not null } source ? source.Source : null;
        var attribute = outcome.DynamicAttribute ?? DynamicAttributeEvidence.Unavailable(global::Trace.Browser.Trace.DynamicAttributeStatus.RuntimeEvidenceUnavailable);
        var dom = outcome.DynamicDom ?? DynamicDomEvidence.Unavailable(global::Trace.Browser.Trace.DynamicDomStatus.RuntimeEvidenceUnavailable);
        var network = outcome.NetworkCausality ?? NetworkCausalityEvidence.Unavailable(NetworkStatus.Operation);
        var browser = outcome.BrowserCdp ?? BrowserCdpEvidence.Unavailable(global::Trace.Browser.Trace.BrowserCdpStatus.Unavailable);
        var live = outcome.LiveSource ?? LiveSourceAuthorityEvidence.Unavailable(global::Trace.Browser.Trace.LiveSourceStatus.Unavailable);
        return new Facts(
            LiveInteraction: "CONFIRMED",
            StructuralMatch: proven ? "CONFIRMED" : "UNVERIFIED",
            StructuralReason: proven ? null : structural?.State ?? "LIVE_STATIC_LOCATORS_UNAVAILABLE",
            BuildAuthority: "UNVERIFIED",
            BuildReason: buildReason,
            SourceChain: "UNVERIFIED",
            RawInteraction: "CONFIRMED",
            Synthetic: execution.IsSynthetic,
            RuntimeRegistration: execution.RuntimeRegistration,
            RuntimeHandlerExecution: execution.RuntimeHandlerExecution,
            JQueryDispatch: execution.JQueryDispatch,
            ApplicationHandler: execution.ApplicationHandler,
            SourceAuthority: execution.SourceAuthority,
            TemplateBinding: sourceBinding?.TemplateBinding ?? origin.TemplateBinding,
            TemplateStatus: sourceBinding?.Status ?? origin.PrimaryStatus,
            TemplateSourceAuthority: "UNVERIFIED",
            DynamicAttribute: attribute.AttributeProvenance,
            DynamicAttributeStatus: attribute.PrimaryStatus,
            DynamicAttributeSourceAuthority: "UNVERIFIED",
            ApplicationDataOrigin: global::Trace.Browser.Trace.DynamicAttributeStatus.ApplicationDataNotClaimed,
            DynamicDom: dom.Provenance,
            DynamicDomStatus: dom.PrimaryStatus,
            DynamicDomSourceAuthority: "UNVERIFIED",
            HtmlDataOrigin: global::Trace.Browser.Trace.DynamicDomStatus.HtmlDataOriginNotClaimed,
            NetworkCausality: network.State, NetworkCausalityStatus: network.Reason,
            BrowserCdp: browser.State, BrowserCdpStatus: browser.Reason,
            LiveSource: live.State, LiveSourceStatus: live.Reason);
    }

    public static string Describe(InteractionOutcome outcome)
    {
        var facts = Evaluate(outcome);
        var lines = new List<string>
        {
            "LIVE INTERACTION: " + facts.LiveInteraction + " (tıklama yakalandı)" +
                (outcome.Tag is { } tag ? " | etiket: " + tag : string.Empty) +
                (outcome.TargetPath is { } path ? " | yapisal konum: " + path : string.Empty),
            "STATIC STRUCTURAL MATCH: " + facts.StructuralMatch +
                (facts.StructuralReason is { } reason ? " / " + reason : string.Empty) +
                (outcome.Structural is { } structural ? " | " + structural.Describe() : string.Empty),
            "DEPLOYED BUILD AUTHORITY: " + facts.BuildAuthority + " / " + facts.BuildReason,
            "SOURCE CHAIN: " + facts.SourceChain,
            "RAW INTERACTION: " + facts.RawInteraction + (facts.Synthetic ? " (SYNTHETIC / guvenilir kullanıcı olayi değil)" : " (isTrusted)"),
            "RUNTIME REGISTRATION: " + facts.RuntimeRegistration,
            "RUNTIME HANDLER EXECUTION: " + facts.RuntimeHandlerExecution +
                (outcome.Execution is { IsSealed: true } execution ? " | " + execution.Describe() : " / " + (outcome.Execution?.State ?? ExecutionUnavailable)),
            "JQUERY DISPATCH: " + facts.JQueryDispatch + " / JQUERY_DISPATCHER_IDENTITY_NOT_SAFELY_INSPECTABLE",
            "APPLICATION HANDLER: " + facts.ApplicationHandler + " / APPLICATION_HANDLER_IDENTITY_UNVERIFIED",
            "SOURCE AUTHORITY: " + facts.SourceAuthority + " (çalışma zamani yurutmesi kaynak dogrulamasi degildir)",
            "TEMPLATE BINDING (A3): " + facts.TemplateBinding + " / " + facts.TemplateStatus +
                (outcome.TemplateOrigin?.RuntimeObserverState is { } observer ? " | ayristirici gözlemi: " + observer + " / " + (outcome.TemplateOrigin.RuntimeObserverReason ?? "-") : string.Empty) +
                (outcome.TemplateOrigin?.Reason is { } originReason && originReason != facts.TemplateStatus ? " | " + originReason : string.Empty)
        };
        foreach (var subject in outcome.TemplateOrigin?.Subjects ?? [])
            lines.Add("  TEMPLATE ORIGIN " + subject.Describe());
        lines.Add("TEMPLATE SOURCE AUTHORITY (A3): " + facts.TemplateSourceAuthority + " / " + TemplateOriginStatus.SourceAuthorityDeferred);
        var attribute = outcome.DynamicAttribute;
        lines.Add("DYNAMIC ATTRIBUTE (A4): " + facts.DynamicAttribute + " / " + facts.DynamicAttributeStatus +
            (attribute is not null ? " | onaylanan nitelik: " + attribute.ConfirmedCount : string.Empty) +
            (attribute?.RuntimeObserverState is { } lineage ? " | nitelik soyu gözlemi: " + lineage + " / " + (attribute.RuntimeObserverReason ?? "-") : string.Empty) +
            (attribute?.Reason is { } attributeReason && attributeReason != facts.DynamicAttributeStatus ? " | " + attributeReason : string.Empty));
        foreach (var record in attribute?.Records ?? [])
            lines.Add("  DYNAMIC ATTRIBUTE " + record.Describe());
        lines.Add("APPLICATION DATA ORIGIN (A4): UNVERIFIED / " + facts.ApplicationDataOrigin);
        lines.Add("DYNAMIC ATTRIBUTE SOURCE AUTHORITY (A4): " + facts.DynamicAttributeSourceAuthority + " / " + global::Trace.Browser.Trace.DynamicAttributeStatus.SourceAuthorityDeferred);
        var dom = outcome.DynamicDom;
        lines.Add("DYNAMIC DOM (A5): " + facts.DynamicDom + " / " + facts.DynamicDomStatus +
            (dom is not null ? " | onaylanan dugum: " + dom.ConfirmedCount : string.Empty) +
            (dom?.RuntimeObserverState is { } observed ? " | dinamik DOM gözlemi: " + observed + " / " + (dom.RuntimeObserverReason ?? "-") : string.Empty) +
            (dom?.Reason is { } domReason && domReason != facts.DynamicDomStatus ? " | " + domReason : string.Empty));
        foreach (var record in dom?.Records ?? []) lines.Add("  DYNAMIC DOM " + record.Describe());
        lines.Add("HTML DATA ORIGIN (A5): UNVERIFIED / " + facts.HtmlDataOrigin);
        lines.Add("DYNAMIC DOM ATTRIBUTE PROVENANCE (A5): UNVERIFIED / " + global::Trace.Browser.Trace.DynamicDomStatus.AttributeProvenanceNotClaimed);
        lines.Add("DYNAMIC DOM SOURCE AUTHORITY (A5): " + facts.DynamicDomSourceAuthority + " / " + global::Trace.Browser.Trace.DynamicDomStatus.SourceAuthorityDeferred);
        lines.Add("NETWORK CAUSALITY (A6): " + facts.NetworkCausality + " / " + facts.NetworkCausalityStatus +
            " | request initiations: " + (outcome.NetworkCausality?.ConfirmedCount ?? 0));
        lines.Add("NETWORK CLAIM SCOPE (A6): NATIVE_FETCH_INVOCATION / COMPLETION_NOT_CLAIMED / SERVER_RECEIPT_NOT_CLAIMED / BACKEND_EXECUTION_NOT_CLAIMED");
        foreach (var operation in outcome.NetworkCausality?.Operations ?? [])
            lines.Add("  NETWORK OPERATION " + operation.OperationId + ": " + operation.Status +
                (operation.CallsiteId is { } site ? " | callsite " + site + " | " + operation.Method + " " + operation.Path : string.Empty));
        lines.Add("NETWORK SOURCE AUTHORITY (A6): UNVERIFIED / " + NetworkStatus.SourceAuthority);
        lines.Add("NAVIGATION CAUSALITY (NAV): " + (outcome.NavigationCausality?.State ?? "UNVERIFIED") + " / " +
            (outcome.NavigationCausality?.Reason ?? NavigationStatus.NoFact) + " | confirmed facts: " + (outcome.NavigationCausality?.ConfirmedCount ?? 0));
        lines.Add("NAVIGATION CLAIM SCOPE (NAV): UI_TO_SINGLE_DOCUMENT_REQUEST / BACKEND_NOT_CLAIMED / ROUTE_RESOLUTION_NOT_CLAIMED / BODY_NOT_CLAIMED");
        foreach (var navigationFact in outcome.NavigationCausality?.Facts ?? [])
            lines.Add("  NAVIGATION FACT " + navigationFact.FactId + ": " + navigationFact.Status +
                (navigationFact.Method is { } navMethod ? " | " + navMethod + " " + navigationFact.Path : string.Empty) +
                (navigationFact.SubmitterName is { } navName ? " | submitter " + navName : string.Empty));
        lines.Add("NAVIGATION CDP VERIFICATION (A7-NAV): " + (outcome.NavigationCdp?.State ?? "UNVERIFIED") + " / " +
            (outcome.NavigationCdp?.Reason ?? NavigationCdpStatus.Unavailable) +
            " | verified navigation requests: " + (outcome.NavigationCdp?.VerifiedCount ?? 0) +
            " | browser navigation events: " + (outcome.NavigationCdp?.BrowserRequestEvents ?? 0));
        foreach (var navigationCheck in outcome.NavigationCdp?.Verifications ?? [])
            lines.Add("  NAVIGATION BROWSER " + navigationCheck.FactId + ": " + navigationCheck.Status +
                (navigationCheck.BrowserRequest is { } navRequest ? " | browser request " + navRequest : string.Empty));
        lines.Add("BROWSER CDP VERIFICATION (A7): " + facts.BrowserCdp + " / " + facts.BrowserCdpStatus +
            " | verified request initiations: " + (outcome.BrowserCdp?.VerifiedCount ?? 0) +
            " | browser request events: " + (outcome.BrowserCdp?.BrowserRequestEvents ?? 0));
        lines.Add("BROWSER CLAIM SCOPE (A7): BROWSER_REQUEST_INITIATION_OBSERVED / A6_CAUSALITY_NOT_REPLACED / WIRE_TRANSFER_NOT_CLAIMED / SERVER_RECEIPT_NOT_CLAIMED / RESPONSE_NOT_CLAIMED");
        foreach (var verification in outcome.BrowserCdp?.Verifications ?? [])
            lines.Add("  BROWSER VERIFICATION " + verification.OperationId + ": " + verification.Status +
                (verification.CallsiteId is { } a6Site ? " | A6 callsite " + a6Site : string.Empty) +
                (verification.BrowserRequest is { } request ? " | browser request " + request : string.Empty));
        lines.Add("BROWSER SOURCE AUTHORITY (A7): UNVERIFIED / " + global::Trace.Browser.Trace.BrowserCdpStatus.SourceAuthority);
        var live = outcome.LiveSource;
        lines.Add("LIVE SOURCE AUTHORITY (A8): " + facts.LiveSource + " / " + facts.LiveSourceStatus +
            " | verified source claims: " + (live?.VerifiedCount ?? 0) + " | live source reads: " + (live?.SourceReads ?? 0) +
            (live?.AuthorityReason is { } stop ? " | snapshot authority: " + stop : string.Empty));
        lines.Add("LIVE SOURCE CLAIM SCOPE (A8): RUNTIME_SCRIPT_TEXT_EQUALS_SNAPSHOT_FILE / " + global::Trace.Browser.Trace.LiveSourceStatus.Contract +
            " / DEPLOYMENT_PIPELINE_NOT_CLAIMED / BUILD_PROVENANCE_NOT_CLAIMED / SOURCE_MAP_NOT_AUTHORITY / BACKEND_NOT_CLAIMED / PREDECESSOR_STATUS_NOT_CHANGED");
        foreach (var claim in live?.Claims ?? [])
            lines.Add("  LIVE SOURCE " + claim.Kind + " " + claim.ClaimId + ": " + claim.Status +
                (claim.Repository is not null && claim.Path is not null ? " | " + claim.Repository + ":" + claim.Path : string.Empty) +
                (claim.GitStatus is not null ? " | " + claim.GitStatus : string.Empty) +
                (claim.ContentSha256 is not null ? " | snapshot " + claim.ContentSha256 : string.Empty) +
                (claim.LiveScript is not null ? " | live script " + claim.LiveScript : string.Empty));
        lines.Add("TEMPLATE LIVE SOURCE AUTHORITY (A8): UNVERIFIED / " + global::Trace.Browser.Trace.LiveSourceStatus.ServerTemplate);
        lines.Add("LISTENER LIVE SOURCE AUTHORITY (A8): UNVERIFIED / " + global::Trace.Browser.Trace.LiveSourceStatus.ListenerLocation);
        return string.Join(Environment.NewLine, lines);
    }
}
