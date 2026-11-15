namespace Trace.Browser.Trace;

internal sealed record UiSourceVerificationContext(ExecutionAuthority Authority, ExecutionProvenance Execution,
    TemplateOriginStream Stream, TemplateOriginEvidence Origin, TemplateOriginSet Recomputed, LiveSourceWindow? Window);

/// <summary>Host integration point. S1 OBSERVED, page declarations and aggregate A8 are never receipts.</summary>
internal interface IUiSourceAuthorityProvider
{
    Task<UiSourceAuthorityReceipt?> VerifyAsync(UiSourceVerificationContext context);
}

internal sealed class UiSourceAuthorityReceipt
{
    private UiSourceAuthorityReceipt(UiSourceVerificationContext context, string fileHash, string loader, Func<bool> current, string sourceKind = "HTML", int? occurrence = null, string? targetSelector = null, TemplateOriginRecord? mvcSource = null)
    {
        MvcSource = mvcSource;
        if (mvcSource is not null) context = context with { Origin = context.Origin with { Subjects = [mvcSource] } };
        InteractionId = context.Authority.ArmId;
        Document = context.Origin.Primary!.RuntimeDocumentGeneration;
        Subject = context.Origin.Primary.RuntimeNodeIdentity!;
        Snapshot = context.Recomputed.SnapshotSha256!;
        SourceHash = fileHash;
        RepositoryId = context.Origin.Primary.RepositoryId!;
        SourcePath = context.Origin.Primary.SourcePath!;
        SourceNodeId = context.Origin.Primary.SourceNodeId!;
        Loader = loader;
        IsCurrent = current;
        SourceKind = sourceKind;
        Occurrence = occurrence;
        TargetSelector = targetSelector;
    }
    public string Kind => "A3_TEMPLATE_SOURCE";
    public string SourceKind { get; }
    public string InteractionId { get; }
    public string Document { get; }
    public string Subject { get; }
    public string Snapshot { get; }
    public string SourceHash { get; }
    public string RepositoryId { get; }
    public string SourcePath { get; }
    public string SourceNodeId { get; }
    public string Loader { get; }
    // Reserved for the typed MVC issuer. Until the SAME Ticket's mapped
    // emitter opening is admitted, leave these absent; the click/driver's
    // locator and A2 dispatch occurrence cannot populate source occurrence.
    public int? Occurrence { get; }
    public string? TargetSelector { get; }
    internal TemplateOriginRecord? MvcSource { get; }
    internal Func<bool> IsCurrent { get; }
    internal bool Current
    {
        get
        {
            try { return IsCurrent(); }
            catch (Exception) { return false; } // provider failure cannot publish a source claim
        }
    }

    // Only the host transport invokes this after measuring the parser input, frame and loader.
    internal static UiSourceAuthorityReceipt DirectHtml(UiSourceVerificationContext context, string hash, string loader, Func<bool> current) =>
        new(context, hash, loader, current);

    // A live private host compiler/render proof AND a live owned browser proof
    // are both required. No overload accepts OBSERVED rows or an enable flag.
    internal static UiSourceAuthorityReceipt? OwnedLiteralRazor(UiSourceVerificationContext context,
        UiSourceRazorAuthority.VerifiedDocument document)
        => document.Current && document.Matches(context) ?
            new(context, document.SourceHash, document.Loader, () => document.Current && document.Matches(context), "RAZOR") : null;
    internal static UiSourceAuthorityReceipt? OwnedMvcRazor(UiSourceVerificationContext context,
        UiSourceMvcRazorAuthority.VerifiedDocument document) => document.Current && document.Matches(context) && document.Occurrence > 0 ?
            new(context, document.SourceHash, document.Loader, () => document.Current && document.Matches(context), "RAZOR", document.Occurrence, document.TargetSelector, document.Source) : null;
}

internal sealed class UiSourceClaimDecision
{
    private UiSourceClaimDecision(string gate, string reason, TemplateOriginRecord? source = null,
        UiSourceAuthorityReceipt? receipt = null, string? setHash = null)
    { Gate = gate; Reason = reason; Source = source; Receipt = receipt; SetHash = setHash; }
    public string Gate { get; }
    public string Reason { get; }
    public TemplateOriginRecord? Source { get; }
    public UiSourceAuthorityReceipt? Receipt { get; }
    public string? SetHash { get; }
    public int? Occurrence => Receipt?.Occurrence;
    public string? TargetSelector => Receipt?.TargetSelector;
    public bool Confirmed => Gate == "PASS" && Receipt?.Current == true;
    public static UiSourceClaimDecision Unverified(string gate, string reason) => new(gate, reason);
    internal static UiSourceClaimDecision Verified(TemplateOriginRecord source, UiSourceAuthorityReceipt receipt, string setHash) =>
        new("PASS", "UI_SOURCE_CONFIRMED", source, receipt, setHash);
}

/// <summary>D-008: sealed raw runtime facts are evaluated again against a server set regenerated from bytes.</summary>
internal static class UiSourceClaimVerifier
{
    public static async Task<UiSourceClaimDecision> VerifyAsync(UiSourceVerificationContext context, IUiSourceAuthorityProvider? provider)
    {
        var a = context.Authority;
        var e = context.Execution;
        var authenticated = a.Evaluate();
        if (!a.RequireTrusted || !a.AckValid || a.BoundRoot is null)
            return UiSourceClaimDecision.Unverified("G1", "UNVERIFIED_UI_SOURCE_TRUSTED_ROOT_REQUIRED");
        if (!e.IsSealed || !authenticated.IsSealed || !context.Stream.BelongsTo(a))
            return UiSourceClaimDecision.Unverified("G2", "UNVERIFIED_UI_SOURCE_SEALED_ROOT_REQUIRED");
        if (e.RootTrusted != true || authenticated.RootTrusted != true)
            return UiSourceClaimDecision.Unverified("G1", "UNVERIFIED_UI_SOURCE_TRUSTED_ROOT_REQUIRED");
        var source = context.Origin.Primary;
        var ack = a.AckIdentity;
        bool transform = source?.Status == TemplateOriginStatus.Transform && source.TransformCandidates > 0 && source.ParserRepairCandidates == 0;
        bool literal = source?.Status == TemplateOriginStatus.Confirmed && source.LiteralCandidates == 1 && source.DynamicAttributeCandidates == 0 &&
            source.TransformCandidates == 0 && source.ParserRepairCandidates == 0;
        if (context.Origin.State != TemplateOriginEvidence.Evaluated || source is null || source.Level != 0 ||
            (!literal && !transform) || source.RuntimeNodeIdentity is null ||
            source.RuntimeDocumentGeneration != ack.Document + ":" + ack.Epoch ||
            (literal && (source.RepositoryId is null || source.SourcePath is null || source.SourceNodeId is null || source.AnalyzedSnapshotSha256 is null ||
            source.StartLine is not > 0 || source.StartColumn is not >= 0 || source.EndLine is not > 0 || source.EndColumn is not >= 0)))
            return UiSourceClaimDecision.Unverified("G3", source?.Status ?? context.Origin.Reason ?? "UNVERIFIED_UI_SOURCE_RAW_TARGET_REQUIRED");
        var set = context.Recomputed;
        if (!set.IsReady || (literal && set.SnapshotSha256 != source.AnalyzedSnapshotSha256))
            return UiSourceClaimDecision.Unverified("GV", set.Reason ?? "UNVERIFIED_UI_SOURCE_RECOMPUTATION_REQUIRED");
        var rebuilt = context.Stream.Evaluate(e, set).Primary;
        // StaticLocatorId is a cross-reference, not an independent verifier input or authority.
        if (rebuilt is null || source with { StaticLocatorId = null } != rebuilt with { StaticLocatorId = null })
            return UiSourceClaimDecision.Unverified("GV", "UNVERIFIED_UI_SOURCE_RECOMPUTATION_MISMATCH");
        UiSourceAuthorityReceipt? receipt = null;
        try { if (provider is not null) receipt = await provider.VerifyAsync(context).WaitAsync(TimeSpan.FromSeconds(2)).ConfigureAwait(true); }
        catch (Exception)
        { }
        if (transform)
        {
            // Only the private typed MVC issuer can replace the deferred A3
            // source fields. A generic provider/HTML receipt cannot do so.
            if (receipt?.MvcSource is not {} mapped || receipt.Occurrence is not > 0 || string.IsNullOrWhiteSpace(receipt.TargetSelector) ||
                mapped != ResolveMvcSource(context, receipt.SourceHash, "/" + mapped.SourcePath,
                    mapped.StartLine, mapped.StartColumn, mapped.EndLine, mapped.EndColumn) || !receipt.Current)
                return UiSourceClaimDecision.Unverified("G3", source.Status);
            source = mapped;
        }
        var files = set.Files.Where(f => f.RepositoryId == source.RepositoryId && f.Path == source.SourcePath).ToArray();
        if (files.Length != 1) return UiSourceClaimDecision.Unverified("GV", "UNVERIFIED_UI_SOURCE_FILE_REQUIRED");
        if (receipt is null || receipt.Kind != "A3_TEMPLATE_SOURCE" || receipt.SourceKind != source.TemplateKind || receipt.InteractionId != a.ArmId ||
            receipt.Document != source.RuntimeDocumentGeneration || receipt.Subject != source.RuntimeNodeIdentity ||
            receipt.Snapshot != source.AnalyzedSnapshotSha256 || receipt.SourceHash != files[0].SourceSha256 ||
            receipt.RepositoryId != source.RepositoryId || receipt.SourcePath != source.SourcePath || receipt.SourceNodeId != source.SourceNodeId ||
            string.IsNullOrWhiteSpace(receipt.Loader) || !receipt.Current)
            return UiSourceClaimDecision.Unverified("G8", TemplateOriginStatus.SourceAuthorityDeferred);
        return UiSourceClaimDecision.Verified(source, receipt, set.SetSha256!);
    }

    // Selection is by the emitter's SAME Ticket source span, never by a caller
    // locator. This only projects a candidate; it cannot issue a receipt.
    internal static TemplateOriginRecord? ResolveMvcSource(UiSourceVerificationContext context, string hash, string identifier,
        int? startLine, int? startColumn, int? endLine, int? endColumn)
    {
        var anchors = context.Stream.Anchors(context.Execution, context.Recomputed);
        if (anchors.Failure != null || anchors.Nodes.FirstOrDefault() is not {} anchor || anchor.Level != 0 ||
            anchor.Record != context.Origin.Primary || anchor.Record.Status is not (TemplateOriginStatus.Confirmed or TemplateOriginStatus.Transform)) return null;
        var matches = (anchor.Counts?.Compatible ?? []).Where(c => {
            var f = context.Recomputed.Files[c.File];
            return f.Kind == "RAZOR" && f.SourceSha256 == hash && "/" + f.Path == identifier &&
                c.StartLine == startLine && c.StartColumn == startColumn && c.EndLine == endLine && c.EndColumn == endColumn &&
                c.Class != "PARSER_REPAIR";
        }).ToArray();
        if (matches.Length != 1) return null;
        var candidate = matches[0]; var file = context.Recomputed.Files[candidate.File];
        return anchor.Record with { Status = TemplateOriginStatus.Confirmed, RepositoryId = file.RepositoryId,
            AnalyzedSnapshotSha256 = context.Recomputed.SnapshotSha256, SourcePath = file.Path, TemplateKind = file.Kind,
            SourceNodeId = candidate.Id, StaticLocatorId = candidate.StaticLocatorId, StartLine = candidate.StartLine,
            StartColumn = candidate.StartColumn, EndLine = candidate.EndLine, EndColumn = candidate.EndColumn };
    }
}
