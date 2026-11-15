using System.Globalization;

namespace Trace.Browser.Trace;

internal sealed record RuntimeWitnessArmObservation(string Arm, string Document, int Epoch,
    int Tree, int Event, int Occurrence, bool Sealed);

/// <summary>
/// V12.7-A2 FIX1: the host decides runtime execution authority for one arm.
///
/// Input is only (1) the arm acknowledgement returned by the document-start
/// closure, verified with the private <see cref="HostCapability"/>, and (2) the
/// structural messages that closure posts at actual wrapper entry, carrying the
/// per-arm key that only the host and that closure know. Receiving a WebMessage
/// is not authority: page code can post anything. A message without the arm key
/// is ignored; a message with it must fit an exact, gap-free, bounded grammar,
/// or the whole interaction is refused. Every count is re-derived here; the
/// closure's own totals are only cross-checked.
///
/// RUNTIME HANDLER EXECUTION is CONFIRMED only when the stream is complete
/// (SEAL), the root is bound to the armed event type (and trusted when required)
/// in the acknowledged document epoch, and a root-dispatch execution is linked to
/// exactly one known registration of that epoch.
/// </summary>
internal sealed class ExecutionAuthority
{
    public const string Prefix = "TRACEX1|";
    public const int MaxMessages = 20002;
    public const int MaxMessageLength = 2048;
    public const int MaxRegistrations = 20000;

    private static readonly HashSet<string> Kinds = new(StringComparer.Ordinal) { "WINDOW", "ELEMENT", "DOCUMENT", "DOCUMENT_FRAGMENT", "OTHER_EVENT_TARGET" };
    private static readonly HashSet<string> LinkStates = new(StringComparer.Ordinal)
    {
        "LINKED_EXACT", "REGISTRATION_LINK_AMBIGUOUS", "REGISTRATION_NOT_OBSERVED", "REGISTRATION_LINK_UNVERIFIED", "REGISTRATION_EPOCH_STALE"
    };
    private static readonly HashSet<string> Phases = new(StringComparer.Ordinal) { "NONE", "CAPTURING", "AT_TARGET", "BUBBLING" };
    private static readonly HashSet<string> Lifecycles = new(StringComparer.Ordinal)
    {
        "ACTIVE", "UNVERIFIED_OPTIONS", "UNVERIFIED_ONCE_LIFECYCLE", "UNVERIFIED_SIGNAL_LIFECYCLE", "UNVERIFIED_DUPLICATE_LIFECYCLE",
        "UNVERIFIED_REMOVAL", "UNVERIFIED_DOCUMENT_RESET", "UNVERIFIED_CROSS_REALM"
    };
    // A root with any of these cannot carry execution authority.
    private static readonly string[] NonAuthoritativeReasons =
        ["EXECUTION_OBSERVER_ERROR", "EXECUTION_MESSAGE_LIMIT", "ROOT_EVENT_NESTED_DISPATCH", "REGISTRY_INCOMPLETE", "INSTALLATION_TIMING_UNVERIFIED",
         "UNVERIFIED_EARLY_SENTINEL", "DISPATCH_OCCURRENCE_LIMIT", "UNVERIFIED_DISPATCH_PATH", "UNVERIFIED_LISTENER_INVOCATION"];

    private sealed record Sentinel(int EventIdentity, int Instance, string? EventType);
    private sealed record Dispatch(int Id, int ParentDispatch, int ParentExecution, int Depth, string? EventType, string Trusted, int PathDepth, int EventIdentity, int Instance);
    private sealed record Execution(int Id, int Dispatch, int RegistrationId, int RegistrationEpoch, string Link, int Candidates, string Phase, string? Lifecycle, bool InPath, int EventIdentity, int Instance);
    private sealed record Seal(int TreeId, bool Bound, int Executions, int Dispatches, int RootExecutions, int Threw, int MaxDepth, int RegistrationTotal, string[] Reasons);

    private sealed class Tree(int id, string eventType, string trusted, bool nested, int pathDepth, bool pathTruncated, int relevant)
    {
        public int Id { get; } = id;
        public string EventType { get; } = eventType;
        public string Trusted { get; } = trusted;
        public bool Nested { get; } = nested;
        public int PathDepth { get; } = pathDepth;
        public bool PathTruncated { get; } = pathTruncated;
        public int Relevant { get; } = relevant;
        public Dictionary<int, Dispatch> Dispatches { get; } = [];
        public List<Execution> Executions { get; } = [];
        public HashSet<string> Limits { get; } = new(StringComparer.Ordinal);
    }

    private readonly object _gate = new();
    private readonly HostCapability _capability;
    private readonly TaskCompletionSource<bool> _finished = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly Dictionary<int, Tree> _trees = [];
    private readonly List<string> _bodies = [];
    private readonly Dictionary<int, Sentinel> _sentinels = [];
    private readonly Dictionary<int, string?> _eventTypes = [];
    private int _lastInstance;
    private int _lastEventIdentity;
    private string? _document;
    private int _epoch = -1;
    private string _flags = string.Empty;
    private int _expectedSequence = 1;
    private int _lastTreeId;
    private Tree? _bound;
    private Seal? _seal;
    private bool _epochChanged;
    private string? _violation;
    private int? _selectChangeInstance;
    private int? _keyChangeInstance;
    private int? _submitInstance;
    private int? _blurInstance;
    private int? _keyUpInstance;
    private bool _selectRealmUnavailable;

    private bool AllowsRoot(string type) => type == EventType || EventType == "interaction" && type is "click" or "change" or "submit" or "blur" or "keyup";

    public ExecutionAuthority(HostCapability capability, string armId, string armKey, bool requireTrusted, string eventType)
    {
        _capability = capability;
        ArmId = armId;
        ArmKey = armKey;
        RequireTrusted = requireTrusted;
        EventType = eventType;
    }

    public string ArmId { get; }
    public bool RequireTrusted { get; }
    public string EventType { get; }
    private string ArmKey { get; }

    /// <summary>A fresh arm: host-random id and key, never shown to the page before the authenticated arm call.</summary>
    public static ExecutionAuthority Create(HostCapability capability, bool requireTrusted, string eventType = "click") =>
        new(capability, "trace-arm-" + HostCapability.RandomHex(16), HostCapability.RandomHex(32), requireTrusted, eventType);

    public string ArmAuth => _capability.Mac($"arm|{ArmId}|{ArmKey}|{(RequireTrusted ? "1" : "0")}|{EventType}");
    public string SealAuth => _capability.Mac("seal|" + ArmId);
    public string DisarmAuth => _capability.Mac("disarm|" + ArmId);
    public string SnapshotAuth => _capability.Mac("snapshot|" + ArmId);
    public string SelectRealmAuth => _capability.Mac($"select-realms|{ArmId}|{ArmKey}");

    internal void InvalidateSelectRealm()
    {
        lock (_gate) _selectRealmUnavailable = true;
    }

    /// <summary>The arm-script arguments. The key stays inside host-built script text only.</summary>
    internal string ArmKeyForScript => ArmKey;

    public bool AckValid { get; private set; }
    public string? AckFailure { get; private set; }
    public int AcceptedMessages { get; private set; }
    public int IgnoredMessages { get; private set; }
    public string? Violation { get { lock (_gate) return _violation; } }
    public int TreesSeen { get { lock (_gate) return _trees.Count; } }
    public int? BoundTreeId { get { lock (_gate) return _bound?.Id; } }
    public string? BoundEventType { get { lock (_gate) return _bound?.EventType; } }

    /// <summary>V12.7-A3 (read-only): the HMAC-acknowledged document instance and epoch of this arm.</summary>
    internal (string? Document, int Epoch) AckIdentity { get { lock (_gate) return AckValid ? (_document, _epoch) : (null, -1); } }

    /// <summary>V12.7-A3 (read-only): the bound root dispatch (tree, event identity, occurrence).</summary>
    internal (int TreeId, int EventIdentity, int Instance)? BoundRoot
    {
        get { lock (_gate) return _bound is null ? null : (_bound.Id, _bound.Dispatches[1].EventIdentity, _bound.Dispatches[1].Instance); }
    }

    // A single locked observation for the provisional S2 browser collector. It is
    // never a page receipt and never establishes source/transport/method authority.
    internal RuntimeWitnessArmObservation? ObserveRuntimeWitnessArm()
    {
        lock (_gate)
        {
            if (!AckValid || _flags != "TXCE" || _violation is not null || _epochChanged ||
                _bound is null || _bound.Nested || _bound.Trusted != "1") return null;
            var root = _bound.Dispatches[1];
            if (root.EventIdentity <= 0 || root.Instance <= 0) return null;
            return new(ArmId, _document!, _epoch, _bound.Id, root.EventIdentity, root.Instance, _seal is not null);
        }
    }

    /// <summary>Accepted message bodies without the header (no arm key), for privacy tests.</summary>
    public string[] Bodies { get { lock (_gate) return [.. _bodies]; } }

    public Task Finished => _finished.Task;

    /// <summary>ACK|document|epoch|flags|mac, where mac = HMAC(capability, "ack|armId|armKey|document|epoch|flags").</summary>
    public bool AcceptAck(string? ack)
    {
        lock (_gate)
        {
            if (AckValid || AckFailure is not null) return AckValid;
            var parts = ack?.Split('|');
            if (parts is not { Length: 5 } || parts[0] != "ACK" || !IsHex(parts[1], 16) || !TryCount(parts[2], int.MaxValue, out var epoch) ||
                parts[3].Length != 4 || !_capability.Verify($"ack|{ArmId}|{ArmKey}|{parts[1]}|{parts[2]}|{parts[3]}", parts[4]))
            {
                AckFailure = ack is not null && ack.StartsWith("REFUSED|", StringComparison.Ordinal) && ack.Length <= 64 && IsCode(ack[8..])
                    ? "EXECUTION_ARM_" + ack[8..]
                    : "EXECUTION_ARM_NOT_AUTHENTICATED";
                return false;
            }
            _document = parts[1];
            _epoch = epoch;
            _flags = parts[3];
            AckValid = true;
            return true;
        }
    }

    /// <summary>Returns true when the message was addressed to this arm (accepted or refused).</summary>
    public bool OnMessage(string? message)
    {
        if (message is null || !message.StartsWith(Prefix, StringComparison.Ordinal)) return false;
        lock (_gate)
        {
            var parts = message.Length <= MaxMessageLength ? message.Split('|') : null;
            // Page code can post anything; only the arm key makes a message ours.
            if (parts is null || parts.Length < 7 || parts[1] != ArmId || !FixedEquals(parts[2], ArmKey))
            {
                IgnoredMessages++;
                return false;
            }
            if (!AckValid || _violation is not null || _epochChanged || _seal is not null && parts[6] != "SEAL")
            {
                Refuse(_violation ?? (_seal is not null ? "EXECUTION_MESSAGE_AFTER_SEAL" : _epochChanged ? "DOCUMENT_EPOCH_CHANGED" : "EXECUTION_ARM_NOT_AUTHENTICATED"));
                return true;
            }
            if (parts[3] != _document) { Refuse("EXECUTION_DOCUMENT_MISMATCH"); return true; }
            if (!TryCount(parts[4], int.MaxValue, out var epoch) || epoch != _epoch) { Refuse("EXECUTION_EPOCH_MISMATCH"); return true; }
            if (!TryCount(parts[5], MaxMessages, out var sequence) || sequence != _expectedSequence) { Refuse("EXECUTION_STREAM_SEQUENCE"); return true; }
            _expectedSequence++;
            var failure = Apply(parts);
            if (failure is not null) { Refuse(failure); return true; }
            AcceptedMessages++;
            if (_bodies.Count < 256) _bodies.Add(string.Join('|', parts.Skip(6)));
            return true;
        }
    }

    private void Refuse(string reason)
    {
        _violation ??= reason;
        _finished.TrySetResult(false);
    }

    private string? Apply(string[] p)
    {
        switch (p[6])
        {
            case "SENTINEL":
                {
                    // SENTINEL|eventIdentity|dispatchInstance|eventType
                    // Occurrences are allocated in dispatch order and announced in that
                    // order; ones no record names may be skipped, never repeated or reordered.
                    if (p.Length != 10 || !TryCount(p[7], 1_000_000, out var eventIdentity) || eventIdentity == 0 ||
                        !TryCount(p[8], 1_000_000, out var instance) || instance <= _lastInstance ||
                        !(p[9] == "-" || IsEventType(p[9])))
                        return "EXECUTION_MESSAGE_MALFORMED";
                    var type = p[9] == "-" ? null : p[9];
                    if (eventIdentity > _lastEventIdentity)
                    {
                        _lastEventIdentity = eventIdentity;
                        _eventTypes[eventIdentity] = type;
                    }
                    else if (!_eventTypes.TryGetValue(eventIdentity, out var previousType) || previousType != type)
                        return "EXECUTION_MESSAGE_MALFORMED";
                    _lastInstance = instance;
                    _sentinels[instance] = new Sentinel(eventIdentity, instance, type);
                    return null;
                }
            case "ROOT":
                {
                    // ROOT|tree|dispatch|type|trusted|nested|pathDepth|truncated|rawKind|rawTag|relevant|eventIdentity|instance
                    if (p.Length != 19 || !TryCount(p[7], 1_000_000, out var tree) || tree <= _lastTreeId || p[8] != "1" ||
                        !AllowsRoot(p[9]) || !IsTrusted(p[10]) || p[11] is not ("0" or "1") || !TryCount(p[12], 1_000_000, out var pathDepth) ||
                        p[13] is not ("0" or "1") || !(p[14] == "-" || Kinds.Contains(p[14])) || !(p[15] == "-" || IsTag(p[15])) ||
                        !TryCount(p[16], 32 * MaxRegistrations, out var relevant) || !TryOccurrence(p[17], p[18], p[9], out var eventIdentity, out var instance) ||
                        (instance != 0 && _trees.Values.Any(item => item.Dispatches[1].Instance == instance)))
                        return "EXECUTION_MESSAGE_MALFORMED";
                    if (_bound is not null) return "EXECUTION_ROOT_AFTER_BIND";
                    _lastTreeId = tree;
                    var created = new Tree(tree, p[9], p[10], p[11] == "1", pathDepth, p[13] == "1", relevant);
                    created.Dispatches[1] = new Dispatch(1, 0, 0, 0, p[9], p[10], pathDepth, eventIdentity, instance);
                    _trees[tree] = created;
                    if (_trees.Count > 4096) return "EXECUTION_TRACE_LIMIT";
                    return null;
                }
            case "DISPATCH":
                {
                    // DISPATCH|tree|dispatch|parentDispatch|parentExecution|depth|type|trusted|pathDepth|eventIdentity|instance
                    if (p.Length != 17 || !TryTree(p[7], out var tree) || !TryCount(p[8], ExecutionProvenance.MaxDispatches, out var id) ||
                        id != tree.Dispatches.Count + 1 || !TryCount(p[9], ExecutionProvenance.MaxDispatches, out var parent) ||
                        !tree.Dispatches.TryGetValue(parent, out var parentDispatch) || !TryCount(p[10], ExecutionProvenance.MaxExecutions, out var parentExecution) ||
                        parentExecution < 1 || parentExecution > tree.Executions.Count || tree.Executions[parentExecution - 1].Dispatch != parent ||
                        !TryCount(p[11], ExecutionProvenance.MaxNestingDepthLimit, out var depth) || depth != parentDispatch.Depth + 1 ||
                        !(p[12] == "-" || IsEventType(p[12])) || !IsTrusted(p[13]) || !TryCount(p[14], 1_000_000, out var pathDepth) ||
                        !TryOccurrence(p[15], p[16], p[12] == "-" ? null : p[12], out var eventIdentity, out var instance) ||
                        // A child is a later, distinct occurrence: never the root's, never another child's.
                        (instance != 0 && (instance <= tree.Dispatches[1].Instance || tree.Dispatches.Values.Any(item => item.Instance == instance))))
                        return "EXECUTION_MESSAGE_MALFORMED";
                    tree.Dispatches[id] = new Dispatch(id, parent, parentExecution, depth, p[12] == "-" ? null : p[12], p[13], pathDepth, eventIdentity, instance);
                    return null;
                }
            case "EXEC":
                {
                    // EXEC|tree|execution|dispatch|registrationId|registrationEpoch|link|candidates|phase|lifecycle|inPath|eventIdentity|instance
                    if (p.Length != 19 || !TryTree(p[7], out var tree) || !TryCount(p[8], ExecutionProvenance.MaxExecutions, out var id) ||
                        id != tree.Executions.Count + 1 || !TryCount(p[9], ExecutionProvenance.MaxDispatches, out var dispatch) ||
                        !tree.Dispatches.ContainsKey(dispatch) || !TryCount(p[10], MaxRegistrations, out var registration) ||
                        !(p[11] == "-1" || TryCount(p[11], int.MaxValue, out _)) || !LinkStates.Contains(p[12]) ||
                        !TryCount(p[13], 32 * MaxRegistrations, out var candidates) || !Phases.Contains(p[14]) ||
                        !(p[15] == "-" || Lifecycles.Contains(p[15])) || p[16] is not ("0" or "1") ||
                        !TryCount(p[17], 1_000_000, out var eventIdentity) || !TryCount(p[18], 1_000_000, out var instance))
                        return "EXECUTION_MESSAGE_MALFORMED";
                    // The occurrence active for this invocation must be the one its dispatch was
                    // recorded for: a later dispatch of the same Event never joins an earlier one.
                    if (instance != tree.Dispatches[dispatch].Instance || eventIdentity != tree.Dispatches[dispatch].EventIdentity)
                        return "EXECUTION_DISPATCH_INSTANCE_MISMATCH";
                    var registrationEpoch = p[11] == "-1" ? -1 : int.Parse(p[11], NumberStyles.None, CultureInfo.InvariantCulture);
                    // An exact link names exactly one known registration of the acknowledged
                    // epoch; any other shape is refused, never repaired.
                    var exact = p[12] == "LINKED_EXACT";
                    if (exact != (registration > 0) || exact != (registrationEpoch >= 0) || exact != (p[15] != "-") ||
                        // An exact link names a live registration: removed, reset, cross-realm
                        // or duplicate lifecycles are never exact (A2-B3-03).
                        (exact && (candidates != 1 || registrationEpoch != _epoch || p[15] is not ("ACTIVE" or "UNVERIFIED_OPTIONS"))) ||
                        (p[12] == "REGISTRATION_LINK_AMBIGUOUS" && candidates < 2) ||
                        (p[12] == "REGISTRATION_NOT_OBSERVED" && candidates != 0))
                        return "EXECUTION_LINK_INCONSISTENT";
                    tree.Executions.Add(new Execution(id, dispatch, registration, registrationEpoch, p[12], candidates, p[14], p[15] == "-" ? null : p[15], p[16] == "1", eventIdentity, instance));
                    return null;
                }
            case "BIND":
                {
                    // BIND|tree|dispatch|type|trusted|phase|eventIdentity|instance
                    if (p.Length != 14 || !TryTree(p[7], out var tree) || p[8] != "1" || !AllowsRoot(p[9]) || p[9] != tree.EventType ||
                        !IsTrusted(p[10]) || p[10] != tree.Trusted || p[11] is not ("1" or "2") ||
                        !TryCount(p[12], 1_000_000, out var eventIdentity) || !TryCount(p[13], 1_000_000, out var instance) ||
                        instance != tree.Dispatches[1].Instance || eventIdentity != tree.Dispatches[1].EventIdentity)
                        return "EXECUTION_MESSAGE_MALFORMED";
                    if (_bound is not null) return "EXECUTION_DUPLICATE_BIND";
                    if (RequireTrusted && p[10] != "1") return "EXECUTION_UNTRUSTED_ROOT";
                    if (p[9] == "change" && ((_selectChangeInstance != instance && _keyChangeInstance != instance) || p[10] != "1")) return "SELECT_CHANGE_PROOF_UNAVAILABLE";
                    if (p[9] == "submit" && (_submitInstance != instance || p[10] != "1")) return "SUBMIT_PROOF_UNAVAILABLE";
                    if (p[9] == "blur" && (_blurInstance != instance || p[10] != "1")) return "BLUR_PROOF_UNAVAILABLE";
                    if (p[9] == "keyup" && (_keyUpInstance != instance || p[10] != "1")) return "KEY_UP_PROOF_UNAVAILABLE";
                    _bound = tree;
                    return null;
                }
            case "SELECT":
                {
                    // SELECT|gestureIdentity|gestureInstance|gestureType|inputIdentity|inputInstance|changeIdentity|changeInstance|stable
                    if (p.Length != 15 || !AllowsRoot("change") || _selectChangeInstance is not null || _bound is not null ||
                        p[9] is not ("keydown" or "pointerdown") || p[14] != "1" ||
                        !TryOccurrence(p[7], p[8], p[9], out _, out var gesture) || gesture == 0 ||
                        !TryOccurrence(p[10], p[11], "input", out _, out var input) || input <= gesture ||
                        !TryOccurrence(p[12], p[13], "change", out _, out var change) || change <= input)
                        return "SELECT_CHANGE_PROOF_INVALID";
                    _selectChangeInstance = change;
                    return null;
                }
            case "KEY_CHANGE":
                {
                    // KEY_CHANGE|gestureIdentity|gestureInstance|gestureType|inputIdentity|inputInstance|changeIdentity|changeInstance|stable
                    if (p.Length != 15 || !AllowsRoot("change") || _keyChangeInstance is not null || _bound is not null ||
                        p[9] is not ("keydown" or "pointerdown") || p[14] != "1" ||
                        !TryOccurrence(p[7], p[8], p[9], out _, out var gesture) || gesture == 0 ||
                        !TryOccurrence(p[10], p[11], "input", out _, out var input) || input <= gesture ||
                        !TryOccurrence(p[12], p[13], "change", out _, out var change) || change <= input)
                        return "KEY_CHANGE_PROOF_INVALID";
                    _keyChangeInstance = change;
                    return null;
                }
            case "KEY_UP":
                {
                    if (p.Length != 15 || EventType != "keyup" || _keyUpInstance is not null || _bound is not null ||
                        p[9] != "keydown" || p[14] != "1" ||
                        !TryOccurrence(p[7], p[8], "keydown", out _, out var gesture) || gesture == 0 ||
                        !TryOccurrence(p[10], p[11], "input", out _, out var input) || input <= gesture ||
                        !TryOccurrence(p[12], p[13], "keyup", out _, out var keyUp) || keyUp <= input)
                        return "KEY_UP_PROOF_INVALID";
                    _keyUpInstance = keyUp;
                    return null;
                }
            case "KEY_UP_DIRECT":
                {
                    // KEY_UP_DIRECT|gestureIdentity|gestureInstance|keyClass|keyUpIdentity|keyUpInstance|stable
                    if (p.Length != 13 || !AllowsRoot("keyup") || _keyUpInstance is not null || _bound is not null ||
                        p[9] is not ("NAV" or "DISMISS") || p[12] != "1" ||
                        !TryOccurrence(p[7], p[8], "keydown", out _, out var gesture) || gesture == 0 ||
                        !TryOccurrence(p[10], p[11], "keyup", out _, out var keyUp) || keyUp <= gesture)
                        return "KEY_UP_PROOF_INVALID";
                    _keyUpInstance = keyUp;
                    return null;
                }
            case "SUBMIT":
                {
                    // SUBMIT|gestureIdentity|gestureInstance|submitIdentity|submitInstance|stable
                    if (p.Length != 12 || !AllowsRoot("submit") || _submitInstance is not null || _bound is not null ||
                        p[11] != "1" ||
                        !(TryOccurrence(p[7], p[8], "keydown", out _, out var gesture) ||
                          TryOccurrence(p[7], p[8], "click", out _, out gesture)) || gesture == 0 ||
                        !TryOccurrence(p[9], p[10], "submit", out _, out var submit) || submit <= gesture)
                        return "SUBMIT_PROOF_INVALID";
                    _submitInstance = submit;
                    return null;
                }
            case "KEY_BLUR":
                {
                    // KEY_BLUR|keyIdentity|keyInstance|blurIdentity|blurInstance|stable
                    if (p.Length != 12 || !AllowsRoot("blur") || _blurInstance is not null || _bound is not null ||
                        p[11] != "1" ||
                        !TryOccurrence(p[7], p[8], "keydown", out _, out var key) || key == 0 ||
                        !TryOccurrence(p[9], p[10], "blur", out _, out var blur) || blur <= key)
                        return "KEY_BLUR_PROOF_INVALID";
                    _blurInstance = blur;
                    return null;
                }
            case "LIMIT":
                {
                    if (p.Length != 9 || !TryTree(p[7], out var tree) || p[8] is not ("EXECUTION_TRACE_LIMIT" or "EVENT_PATH_LIMIT")) return "EXECUTION_MESSAGE_MALFORMED";
                    tree.Limits.Add(p[8]);
                    return null;
                }
            case "SEAL":
                {
                    // SEAL|tree|state|executions|dispatches|rootExecutions|threw|maxDepth|registrationTotal|reasons
                    if (_seal is not null) return "EXECUTION_DUPLICATE_SEAL";
                    if (p.Length != 16 || !TryCount(p[7], 1_000_000, out var tree) || p[8] is not ("SEALED" or "NOT_BOUND") ||
                        !TryCount(p[9], ExecutionProvenance.MaxExecutions, out var executions) || !TryCount(p[10], ExecutionProvenance.MaxDispatches, out var dispatches) ||
                        !TryCount(p[11], ExecutionProvenance.MaxExecutions, out var rootExecutions) || !TryCount(p[12], ExecutionProvenance.MaxExecutions, out var threw) ||
                        !TryCount(p[13], ExecutionProvenance.MaxNestingDepthLimit, out var maxDepth) || !TryCount(p[14], MaxRegistrations, out var total) ||
                        !TryReasons(p[15], out var reasons)) return "EXECUTION_MESSAGE_MALFORMED";
                    _seal = new Seal(tree, p[8] == "SEALED", executions, dispatches, rootExecutions, threw, maxDepth, total, reasons);
                    _finished.TrySetResult(true);
                    return null;
                }
            case "EPOCH":
                {
                    if (p.Length != 8 || !TryCount(p[7], int.MaxValue, out var epoch) || epoch <= _epoch) return "EXECUTION_MESSAGE_MALFORMED";
                    _epochChanged = true;
                    _finished.TrySetResult(false);
                    return null;
                }
            default:
                return "EXECUTION_MESSAGE_MALFORMED";
        }
    }

    public ExecutionProvenance Evaluate()
    {
        lock (_gate)
        {
            if (!AckValid) return ExecutionProvenance.Unavailable(AckFailure ?? "EXECUTION_ARM_NOT_AUTHENTICATED");
            if (_flags[0] != 'T') return ExecutionProvenance.Unavailable("EXECUTION_FRAME_NOT_TOP");
            if (_flags[1] != 'X') return ExecutionProvenance.Unavailable("EXECUTION_OBSERVER_UNAVAILABLE");
            if (_flags[2] != 'C') return ExecutionProvenance.Unavailable("EXECUTION_CHANNEL_UNAVAILABLE");
            if (_flags[3] != 'E') return ExecutionProvenance.Unavailable("DOCUMENT_EPOCH_UNVERIFIABLE");
            if (_violation is not null) return ExecutionProvenance.Unavailable(_violation);
            if (_epochChanged) return ExecutionProvenance.Unavailable("DOCUMENT_EPOCH_CHANGED");
            if (_seal is null) return ExecutionProvenance.Unavailable("EXECUTION_SEAL_MISSING");
            if (!_seal.Bound || _bound is null) return ExecutionProvenance.Unavailable("EXECUTION_INTERACTION_NOT_BOUND");
            var tree = _bound;
            if (tree.EventType is "change" or "submit" or "blur" or "keyup" && _selectRealmUnavailable) return ExecutionProvenance.Unavailable(tree.EventType == "change" ? "SELECT_CHANGE_PROOF_UNAVAILABLE" : tree.EventType == "submit" ? "SUBMIT_PROOF_UNAVAILABLE" : tree.EventType == "keyup" ? "KEY_UP_PROOF_UNAVAILABLE" : "BLUR_PROOF_UNAVAILABLE");
            var rootExecutions = tree.Executions.Where(item => item.Dispatch == 1).ToArray();
            var maxDepth = tree.Dispatches.Values.Max(item => item.Depth);
            if (_seal.TreeId != tree.Id || _seal.Executions != tree.Executions.Count || _seal.Dispatches != tree.Dispatches.Count ||
                _seal.RootExecutions != rootExecutions.Length || _seal.MaxDepth != maxDepth || _seal.Threw > tree.Executions.Count ||
                tree.Executions.Any(item => item.Link == "LINKED_EXACT" && item.RegistrationId > _seal.RegistrationTotal))
            {
                return ExecutionProvenance.Unavailable("EXECUTION_REPORT_INCONSISTENT");
            }

            var reasons = new SortedSet<string>(_seal.Reasons, StringComparer.Ordinal);
            foreach (var limit in tree.Limits) reasons.Add(limit);
            if (tree.Trusted != "1") reasons.Add("SYNTHETIC_ROOT_EVENT");
            if (tree.Nested) reasons.Add("ROOT_EVENT_NESTED_DISPATCH");
            // Without an announced occurrence the root dispatch is not distinguishable
            // from a later dispatch of the same Event: never authoritative.
            if (tree.Dispatches[1].Instance == 0) reasons.Add("UNVERIFIED_EARLY_SENTINEL");
            if (rootExecutions.Length == 0) reasons.Add("NO_OBSERVED_ROOT_EXECUTION");
            foreach (var item in tree.Executions)
            {
                if (item.Link != "LINKED_EXACT") reasons.Add(item.Link);
                if (item.Lifecycle is not null and not "ACTIVE") reasons.Add("LIFECYCLE_UNCERTAIN_AT_EXECUTION");
                if (!item.InPath) reasons.Add("CURRENT_TARGET_OUTSIDE_VISIBLE_PATH");
            }
            foreach (var reason in new[] { "JQUERY_DISPATCHER_IDENTITY_NOT_SAFELY_INSPECTABLE", "APPLICATION_HANDLER_IDENTITY_UNVERIFIED", "SOURCE_AUTHORITY_UNVERIFIED" })
                reasons.Add(reason);

            // A listener inside a closed shadow tree can be exact even though
            // ordinary document code cannot see its currentTarget in the path.
            // The authenticated occurrence and page-side visible-path snapshot
            // still bind it to this root; InPath=false remains an explicit gap.
            var linked = rootExecutions.Where(item => item.Link == "LINKED_EXACT" && item.Instance == tree.Dispatches[1].Instance)
                .Select(item => item.RegistrationId).ToArray();
            var rootAuthoritative = !tree.Nested && (!RequireTrusted || tree.Trusted == "1") && !NonAuthoritativeReasons.Any(reasons.Contains);
            if (!rootAuthoritative && linked.Length > 0)
            {
                reasons.Add("ROOT_EXECUTION_NOT_AUTHORITATIVE");
                linked = [];
            }
            var children = tree.Dispatches.Values.Where(item => item.Id != 1).ToArray();
            return new ExecutionProvenance(
                ExecutionProvenance.Sealed,
                tree.Trusted == "1" ? true : tree.Trusted == "0" ? false : null,
                tree.Executions.Count,
                rootExecutions.Length,
                linked.Length,
                tree.Executions.Count(item => item.Link == "REGISTRATION_LINK_AMBIGUOUS"),
                tree.Executions.Count(item => item.Link == "REGISTRATION_NOT_OBSERVED"),
                _seal.Threw,
                children.Length,
                children.Count(item => item.Trusted != "1"),
                maxDepth,
                tree.PathDepth,
                tree.Relevant,
                reasons.Take(48).ToArray(),
                linked);
        }
    }

    /// <summary>A6 may use only a listener execution that A2 independently sealed
    /// and linked to the exact root dispatch. A page-supplied execution id has no
    /// authority unless it is present in this authenticated A2 tree.</summary>
    // Native default actions need an authenticated root, not a JavaScript
    // listener execution. Keep this authority separate from A2 handler proof.
    internal bool HasAuthoritativeNativeRoot
    {
        get
        {
            lock (_gate)
            {
                var evidence = Evaluate();
                return evidence.IsSealed && evidence.RootTrusted == true && _bound is { EventType: "submit" } tree &&
                    _submitInstance is not null && !tree.Nested &&
                    !NonAuthoritativeReasons.Any(evidence.Reasons.Contains);
            }
        }
    }

    // The handler identity is supplied by the separate exact inline function
    // witness. This grants no general A2 handler/source authority.
    internal bool HasAuthoritativeNavigationRoot
    {
        get
        {
            lock (_gate)
            {
                var evidence = Evaluate();
                return evidence.IsSealed && evidence.RootTrusted == true && _bound is { EventType: "click" or "change" } tree && !tree.Nested &&
                    !NonAuthoritativeReasons.Any(evidence.Reasons.Contains);
            }
        }
    }

    internal bool IsExactRootExecution(int executionId)
    {
        if (Evaluate().RuntimeHandlerExecution != ExecutionProvenance.Confirmed) return false;
        lock (_gate)
        {
            return _bound is { } tree && tree.Executions.Any(item => item.Id == executionId && item.Dispatch == 1 &&
                item.Link == "LINKED_EXACT" && item.Instance == tree.Dispatches[1].Instance);
        }
    }

    private bool TryTree(string value, out Tree tree)
    {
        tree = null!;
        // After BIND only the bound root's tree may continue.
        return TryCount(value, 1_000_000, out var id) && _trees.TryGetValue(id, out tree!) && (_bound is null || ReferenceEquals(_bound, tree));
    }

    /// <summary>
    /// An occurrence named by a dispatch record: 0|0 (none observed), or one the
    /// closure already announced with SENTINEL for the same Event identity and type.
    /// </summary>
    private bool TryOccurrence(string identityText, string instanceText, string? eventType, out int eventIdentity, out int instance)
    {
        instance = 0;
        if (!TryCount(identityText, 1_000_000, out eventIdentity) || !TryCount(instanceText, 1_000_000, out instance)) return false;
        if (instance == 0) return eventIdentity == 0;
        return _sentinels.TryGetValue(instance, out var sentinel) && sentinel.EventIdentity == eventIdentity && sentinel.EventType == eventType;
    }

    private static bool TryCount(string value, int max, out int number)
    {
        number = 0;
        return value.Length is > 0 and <= 10 && value.All(char.IsAsciiDigit) && (value.Length == 1 || value[0] != '0') &&
               int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out number) && number <= max;
    }

    private static bool TryReasons(string value, out string[] reasons)
    {
        reasons = [];
        if (value == "-") return true;
        var list = value.Split(',');
        if (list.Length > 64 || !list.All(IsCode)) return false;
        reasons = list;
        return true;
    }

    private static bool IsTrusted(string value) => value is "0" or "1" or "-";
    private static bool IsCode(string value) => value.Length is > 0 and <= 64 && value.All(character => character is >= 'A' and <= 'Z' or >= '0' and <= '9' or '_');
    private static bool IsHex(string value, int bytes) => value.Length == bytes * 2 && value.All(character => character is >= '0' and <= '9' or >= 'a' and <= 'f');
    private static bool IsTag(string value) => StructuralMatch.SafeTag(value) == value;

    /// <summary>The closure's event-type grammar (A1): letters, ':', '_', '-', no digit, no sensitive word.</summary>
    internal static bool IsEventType(string value) =>
        value.Length is > 0 and <= 64 && char.IsAsciiLetter(value[0]) &&
        value.All(character => char.IsAsciiLetter(character) || character is ':' or '_' or '-') &&
        !new[] { "password", "token", "secret", "account", "card", "iban", "auth", "session" }.Any(word => value.Contains(word, StringComparison.OrdinalIgnoreCase));

    private static bool FixedEquals(string left, string right) =>
        left.Length == right.Length && System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(
            System.Text.Encoding.ASCII.GetBytes(left), System.Text.Encoding.ASCII.GetBytes(right));
}
