namespace Trace.Browser.Trace;

/// <summary>
/// V12.7-A2: which registered native listener the browser actually invoked for
/// one armed interaction. Runtime execution only: it is never source authority,
/// never jQuery-callback identity and never application-handler identity.
///
/// A2 FIX1: produced only by <see cref="ExecutionAuthority"/> from the
/// host-authenticated message stream of the genuine document-start closure. No
/// page-supplied report, count or "CONFIRMED" string is ever read.
/// </summary>
internal sealed record ExecutionProvenance(
    string State,
    bool? RootTrusted,
    int Executions,
    int RootExecutions,
    int LinkedRootExecutions,
    int AmbiguousExecutions,
    int UnobservedRegistrationExecutions,
    int ThrewExecutions,
    int ChildDispatches,
    int SyntheticChildDispatches,
    int MaxNestingDepth,
    int PathDepth,
    int RelevantActiveRegistrations,
    string[] Reasons,
    int[]? LinkedRootRegistrationIds = null,
    JqueryPageIdentity? JqueryIdentity = null)
{
    public const string Sealed = "SEALED";
    public const string Confirmed = "CONFIRMED";
    public const string Unverified = "UNVERIFIED";

    public const int MaxExecutions = 4096;
    public const int MaxDispatches = 64;
    public const int MaxNestingDepthLimit = 8;
    public const int MaxPathDepth = 64;

    public static ExecutionProvenance Unavailable(string reason) =>
        new(reason, null, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, [reason], []);

    public bool IsSealed => State == Sealed;

    /// <summary>The exact A1 registrationIds of the linked root-dispatch executions, in browser order.</summary>
    public int[] LinkedRegistrations => LinkedRootRegistrationIds ?? [];

    /// <summary>A registration on the interaction path, or the one linked to an execution, was observed.</summary>
    public string RuntimeRegistration => IsSealed && (LinkedRootExecutions > 0 || RelevantActiveRegistrations > 0) ? Confirmed : Unverified;

    /// <summary>At least one root-dispatch execution is linked to exactly one observed registration.</summary>
    public string RuntimeHandlerExecution => IsSealed && LinkedRootExecutions > 0 ? Confirmed : Unverified;

    // A native listener installed by jQuery is indistinguishable, without the
    // forbidden jQuery introspection, from any other native listener. The
    // application callback behind a dispatcher is not observed at all.
    public string JQueryDispatch => Unverified;
    public string ApplicationHandler => Unverified;
    public string SourceAuthority => Unverified;

    public bool IsSynthetic => RootTrusted != true;

    public string Describe() =>
        $"gozlenen calisma: {Executions} | kok olay: {RootExecutions} (kayda tam bagli {LinkedRootExecutions}, belirsiz {AmbiguousExecutions}, kaydi gorulmeyen {UnobservedRegistrationExecutions})" +
        $" | hata atan: {ThrewExecutions} | alt olay: {ChildDispatches} (sentetik {SyntheticChildDispatches}, derinlik {MaxNestingDepth}) | yol derinligi: {PathDepth}" +
        (Reasons.Length > 0 ? " | " + string.Join(", ", Reasons) : string.Empty);
}
