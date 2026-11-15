using System.Collections.Immutable;
using System.Reflection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Razor.TagHelpers;
using Microsoft.AspNetCore.Razor.Language;
using Microsoft.AspNetCore.Razor.Runtime.TagHelpers;
using Microsoft.AspNetCore.Razor.TagHelpers;
using TagMode = Microsoft.AspNetCore.Razor.TagHelpers.TagMode;

namespace Trace.RuntimeWitness.CompilerSpike;

[Flags]
internal enum HelperOutputSlots { None = 0, PreElement = 1, PreContent = 2, Content = 4, PostContent = 8, PostElement = 16 }
internal readonly record struct HelperMethodSubject(Guid Mvid, int Token);
internal readonly record struct HelperTypeSubject(Guid Mvid, int Token);
internal readonly record struct HelperExecution(long Instance, HelperTypeSubject Type, HelperMethodSubject Init, HelperMethodSubject ProcessAsync, HelperMethodSubject? Process,
    bool InitStarted, bool InitCompleted, bool Started, bool Completed, int Ordinal,
    HelperOutputSlots Before, HelperOutputSlots After, bool TagNameChanged, bool TagModeChanged, bool AttributeCountChanged,
    bool AttributeIdentitiesChanged, bool ContentInstanceChanged, bool TagNameIsNull)
{
    internal HelperOutputDelta OutputDelta { get; init; }
    internal NativeHelperInvocationSubject? NativeInit { get; init; }
    internal NativeHelperInvocationSubject? NativeProcess { get; init; }
}
internal sealed record HelperSubtreeSnapshot(long ElementInstance, long Occurrence, long Page, int Site,
    bool Closed, bool Fault, string Code, ImmutableArray<SourceSpan> Regions, HelperExecution[] Executions,
    CompiledViewSubject? CompiledView)
{
    internal string TypeBinding { get; init; } = "ASSEMBLY_NAME_LOOKUP_ONLY";
}
public interface IHelperLineageScope : IDisposable { void Complete(); }
internal sealed record CompletedHelperObservation(long Occurrence, long Page, int Site,
    string State, string Code, string MutationCoverage, HelperExecution[] Executions)
{
    internal string TypeBinding { get; init; } = "UNVERIFIED";
}

// Actual framework runner with delegating ITagHelpers in TRACE-owned compiled
// fixtures. No caller IDs, body strings/hashes, timestamps or thread joins. These
// observations are NOT host-certified helper or browser-node authority. Arbitrary
// helper code, components, nested output producers and native ingress still need
// their own certificates; this producer must never issue a product CONFIRMED.
public static class RazorHelperLineage
{
    private static readonly object sync = new();
    private static readonly List<Scope> retained = new();
    private static long nextElement, nextHelper;
    private static long epoch;
    private static int limit = 4096;
    internal static void Reset(int capacity = 4096)
    {
        lock (sync) {
            epoch++;
            foreach (var scope in retained) scope.Reject("HELPER_EPOCH_CLOSED");
            retained.Clear(); limit = Math.Clamp(capacity, 0, 4096);
        }
    }
    internal static HelperSubtreeSnapshot[] Read()
    { lock (sync) return retained.Select(s => s.Read()).ToArray(); }

    // Issued only from the actual tree's compiler-bound occurrence. The private
    // scope remains revocable; no supplied execution arrays become authority.
    internal static CompletedLease CaptureCompleted(EmitterOccurrence occurrence, EmitterSite site, CompiledViewSubject view)
    { lock (sync) return new(occurrence, site, view); }

    internal sealed class CompletedLease
    {
        private readonly EmitterOccurrence occurrence;
        private readonly EmitterSite site;
        private readonly CompiledViewSubject view;
        private readonly long capturedEpoch;
        private readonly Scope? scope;
        private bool rejected;
        internal CompletedLease(EmitterOccurrence occurrence, EmitterSite site, CompiledViewSubject view)
        {
            this.occurrence = occurrence; this.site = site; this.view = view; capturedEpoch = epoch;
            var matches = retained.Where(s => s.OccurrenceId == occurrence.Id).ToArray();
            scope = matches.Length == 1 ? matches[0] : null;
            rejected = site.Kind == SourceEmitterKind.TagHelper ? matches.Length != 1 : matches.Length != 0 || !site.Helpers.IsEmpty;
            _ = Read(); // Capture before the owning request/context retires.
        }
        internal CompletedHelperObservation Read()
        {
            lock (sync) {
                if (capturedEpoch != epoch) rejected = true;
                var matches = retained.Where(s => s.OccurrenceId == occurrence.Id).ToArray();
                if (site.Kind != SourceEmitterKind.TagHelper) {
                    rejected |= matches.Length != 0 || !site.Helpers.IsEmpty;
                    return Result(!rejected, [], "NO_HELPERS");
                }
                rejected |= matches.Length != 1 || !ReferenceEquals(matches.FirstOrDefault(), scope);
                // Completed context objects may be pooled. Validate retained
                // scope state and source lease, never reread retired HttpContext.
                var captured = scope?.ReadCompleted(occurrence, site, view);
                if (captured == null) rejected = true;
                var rows = rejected ? [] : captured!;
                var coverage = rows.Length > 0 && rows.All(e => e.OutputDelta.Complete) ?
                    "IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY" : "SLOT_FLAGS_AND_OUTPUT_IDENTITIES_ONLY";
                return Result(!rejected, rows, coverage);
            }
        }
        private CompletedHelperObservation Result(bool valid, HelperExecution[] rows, string coverage) =>
            new(occurrence.Id, occurrence.Page, site.Id, valid ? "OBSERVED" : "UNVERIFIED",
                valid ? "G8_COMPLETION_HELPER_SAME_EMITTER_ONLY" : "G8_COMPLETION_HELPER_LEASE_UNAVAILABLE",
                valid ? coverage : "UNVERIFIED", rows) {
                    TypeBinding = valid ? scope?.TypeBinding ?? "NO_HELPERS" : "UNVERIFIED"
                };
    }

    public static IHelperLineageScope Begin(int site, object page, TagHelperExecutionContext context, IEmitterScope emitter)
    {
        lock (sync) {
            if (retained.Count >= limit) return Noop.Instance;
            var scope = new Scope(Interlocked.Increment(ref nextElement), page as RazorPageBase, context, emitter, site);
            retained.Add(scope);
            scope.Install(); return scope;
        }
    }
    private static HelperMethodSubject Subject(Type type, string name, Type[] args)
    {
        var map = type.GetInterfaceMap(typeof(ITagHelperComponent));
        var method = map.TargetMethods[Array.FindIndex(map.InterfaceMethods, m => m.Name == name)];
        return new(method.Module.ModuleVersionId, method.MetadataToken);
    }
    private static HelperMethodSubject? SyncProcess(Type type)
    {
        var map = type.GetInterfaceMap(typeof(ITagHelperComponent));
        var asyncMethod = map.TargetMethods[Array.FindIndex(map.InterfaceMethods, m => m.Name == "ProcessAsync")];
        // Only the exact framework base implementation deterministically dispatches
        // virtual Process. An async override's arbitrary internal calls are unknown.
        if (asyncMethod.DeclaringType != typeof(TagHelper)) return null;
        var method = OwnedHelperDispatchBinding.SyncTarget(type);
        return new(method.Module.ModuleVersionId, method.MetadataToken);
    }
    private static HelperOutputSlots Slots(TagHelperOutput output) =>
        (output.PreElement.IsModified ? HelperOutputSlots.PreElement : 0) |
        (output.PreContent.IsModified ? HelperOutputSlots.PreContent : 0) |
        (output.Content.IsModified ? HelperOutputSlots.Content : 0) |
        (output.PostContent.IsModified ? HelperOutputSlots.PostContent : 0) |
        (output.PostElement.IsModified ? HelperOutputSlots.PostElement : 0);
    private static HelperExecution LiveExecution(HelperExecution row) => row with {
        NativeInit = NativeHelperInvocation.Recheck(row.NativeInit),
        NativeProcess = NativeHelperInvocation.Recheck(row.NativeProcess)
    };

    private sealed class Scope : IHelperLineageScope
    {
        internal long OccurrenceId => occurrence.Id;
        internal HelperExecution[]? ReadCompleted(EmitterOccurrence expected, EmitterSite expectedSite, CompiledViewSubject view)
        {
            if (fault || !closed || !complete || !EmitterRuntime.OriginLive(emitter) ||
                occurrence.Id != expected.Id || occurrence.Page != expected.Page || occurrence.Site != expected.Site ||
                !expected.Closed || !expected.Completed ||
                site != expectedSite.Id || compiledView != view || !source.Spans.SequenceEqual(expectedSite.Spans) ||
                proxies.Length != expectedSite.Helpers.Length || proxies.Length == 0 ||
                proxies.Any(p => !p.Row.InitStarted || !p.Row.InitCompleted || !p.Row.Started || !p.Row.Completed) ||
                proxies.Select(p => p.Row.Instance).Distinct().Count() != proxies.Length ||
                !proxies.Select(p => p.Row.Ordinal).Order().SequenceEqual(Enumerable.Range(1, proxies.Length))) return null;
            return proxies.Select(p => LiveExecution(p.Row)).ToArray();
        }
        private readonly long element;
        private readonly RazorPageBase? page;
        private readonly HttpContext? request;
        private readonly TagHelperExecutionContext context;
        private readonly TagHelperContext? helperContext;
        private readonly TagHelperOutput? output;
        private readonly IEmitterScope emitter;
        private readonly int site;
        private EmitterOccurrence occurrence;
        private EmitterSite source;
        private CompiledViewSubject? compiledView;
        private Proxy[] proxies = [];
        private bool closed, complete, fault;
        private int ordinal;
        private string code = "HELPER_EXECUTIONS_OBSERVED";
        internal string TypeBinding { get; private set; } = "ASSEMBLY_NAME_LOOKUP_ONLY";
        internal Scope(long element, RazorPageBase? page, TagHelperExecutionContext context, IEmitterScope emitter, int site)
        {
            this.element = element; this.page = page; this.context = context; this.emitter = emitter; this.site = site;
            request = page?.ViewContext?.HttpContext; helperContext = context?.Context; output = context?.Output;
        }
        internal void Reject(string reason) { if (!fault) code = reason; fault = true; }
        internal void Install()
        {
            if (page == null || context == null || output == null || helperContext == null || request == null ||
                !EmitterRuntime.TryDescribe(emitter, page, site, out occurrence, out source) || source.Kind != SourceEmitterKind.TagHelper) {
                Reject("HELPER_EMITTER_SCOPE_MISSING"); return;
            }
            var originals = context.TagHelpers.ToArray();
            compiledView = EmitterRuntime.DescribeBoundView(page);
            if (source.Helpers.IsEmpty || originals.Length != source.Helpers.Length || originals.Length > 1024 ||
                originals.Distinct(ReferenceEqualityComparer.Instance).Count() != originals.Length) {
                Reject("HELPER_SET_MISMATCH"); return;
            }
            var expected = new HashSet<Type>();
            foreach (var identity in source.Helpers) {
                bool resolved = EmitterRuntime.TryResolveOwnedHelper(page, identity, out var ownedType, out bool applies);
                if (applies) {
                    if (!resolved || ownedType == null || !expected.Add(ownedType)) {
                        Reject("HELPER_OWNED_TYPE_LEASE_UNAVAILABLE"); return;
                    }
                    TypeBinding = "COMPILER_METADATA_AND_RUNTIME_TYPE_IDENTITY_ONLY";
                    continue;
                }
                var assemblies = AppDomain.CurrentDomain.GetAssemblies().Where(a => a.GetName().Name == identity.AssemblyName).ToArray();
                if (assemblies.Length != 1 || assemblies[0].GetType(identity.TypeName) is not Type type || !expected.Add(type)) {
                    Reject("HELPER_TYPE_AUTHORITY_AMBIGUOUS"); return;
                }
            }
            if (originals.Any(h => h == null || !expected.Remove(h.GetType())) || expected.Count != 0) {
                Reject("HELPER_ACTIVATOR_TYPE_MISMATCH"); return;
            }
            if (originals.Any(h => h is TagHelperComponentTagHelper)) {
                Reject("HELPER_COMPONENT_LINEAGE_UNSUPPORTED"); return;
            }
            proxies = originals.Select(h => new Proxy(this, h, Interlocked.Increment(ref nextHelper))).ToArray();
            for (int i = 0; i < proxies.Length; i++) context.TagHelpers[i] = proxies[i];
        }
        private bool Owner(TagHelperContext current, TagHelperOutput? currentOutput = null) =>
            !closed && page != null && ReferenceEquals(page.ViewContext.HttpContext, request) &&
            ReferenceEquals(current, helperContext) && ReferenceEquals(context.Context, helperContext) &&
            ReferenceEquals(context.Output, output) && (currentOutput == null || ReferenceEquals(currentOutput, output)) &&
            EmitterRuntime.TryDescribe(emitter, page, site, out var live, out _) && live.Id == occurrence.Id;
        private bool SetIntact() => context.TagHelpers.Count == proxies.Length &&
            context.TagHelpers.All(h => h is Proxy proxy && proxies.Contains(proxy)) &&
            context.TagHelpers.Distinct(ReferenceEqualityComparer.Instance).Count() == proxies.Length;
        internal void InitStart(Proxy proxy, TagHelperContext current)
        {
            lock (sync) {
                if (!Owner(current) || !SetIntact() || proxy.Row.InitStarted || proxies.Any(p => p.Row.Started)) Reject("HELPER_INIT_SEQUENCE_INVALID");
                proxy.Row = proxy.Row with { InitStarted = true };
            }
        }
        internal void InitStop(Proxy proxy, bool success)
        { lock (sync) { proxy.Row = proxy.Row with { InitCompleted = success }; if (!success) Reject("HELPER_INIT_ABORTED"); } }
        internal void Start(Proxy proxy, TagHelperContext current, TagHelperOutput actual)
        {
            lock (sync) {
                if (!Owner(current, actual) || !SetIntact() || proxy.Row.Started || proxies.Any(p => !p.Row.InitCompleted || p.Row.Started && !p.Row.Completed))
                    Reject("HELPER_PROCESS_SEQUENCE_INVALID");
                proxy.Row = proxy.Row with { Started = true, Ordinal = ++ordinal, Before = Slots(actual) };
            }
        }
        internal void Stop(Proxy proxy, TagHelperContext current, TagHelperOutput actual, bool success,
            string? tagName, TagMode tagMode, TagHelperAttribute[] attributes, TagHelperContent content, HelperOutputDelta delta)
        {
            lock (sync) {
                if (!Owner(current, actual) || !SetIntact() || !success) Reject("HELPER_PROCESS_ABORTED_OR_OWNER_CHANGED");
                proxy.Row = proxy.Row with { Completed = success, After = Slots(actual),
                    TagNameChanged = tagName != actual.TagName, TagModeChanged = tagMode != actual.TagMode,
                    AttributeCountChanged = attributes.Length != actual.Attributes.Count,
                    AttributeIdentitiesChanged = attributes.Length != actual.Attributes.Count ||
                        attributes.Where((attribute, index) => !ReferenceEquals(attribute, actual.Attributes[index])).Any(),
                    ContentInstanceChanged = !ReferenceEquals(content, actual.Content), TagNameIsNull = actual.TagName == null,
                    OutputDelta = delta };
            }
        }
        public void Complete()
        {
            lock (sync) {
                if (closed || complete || helperContext == null || !Owner(helperContext) || !SetIntact() ||
                    proxies.Length == 0 || proxies.Any(p => !p.Row.InitCompleted || !p.Row.Completed)) Reject("HELPER_SET_INCOMPLETE");
                complete = true;
            }
        }
        public void Dispose()
        {
            lock (sync) {
                if (closed) { Reject("HELPER_CLOSE_REPLAY"); return; }
                if (!complete || helperContext == null || !Owner(helperContext) || !SetIntact()) Reject("HELPER_RENDER_INCOMPLETE");
                // Restore only our proxies, preserving the framework's actual
                // helper sorting and any unowned list edits. Never clear the list.
                if (context != null) for (int i = 0; i < context.TagHelpers.Count; i++)
                    if (context.TagHelpers[i] is Proxy proxy && proxies.Contains(proxy)) context.TagHelpers[i] = proxy.Inner;
                closed = true;
            }
        }
        internal HelperSubtreeSnapshot Read()
        {
            if (!EmitterRuntime.OriginLive(emitter)) Reject("HELPER_EMITTER_OR_SOURCE_CLOSED");
            try { if (page != null && !ReferenceEquals(page.ViewContext.HttpContext, request)) Reject("HELPER_REQUEST_CHANGED"); }
            catch { Reject("HELPER_REQUEST_CHANGED"); }
            // Completed pooled execution contexts can be reused by the framework.
            // Do not reread them as the original element after closure.
            return new(element, occurrence.Id, occurrence.Page, site, closed, fault, code,
                fault ? [] : source.Spans, fault ? [] : proxies.Select(p => LiveExecution(p.Row)).ToArray(), fault ? null : compiledView) {
                    TypeBinding = fault ? "UNVERIFIED" : TypeBinding
                };
        }
    }
    private sealed class Proxy : ITagHelper
    {
        private readonly Scope scope;
        internal readonly ITagHelper Inner;
        internal HelperExecution Row;
        internal Proxy(Scope scope, ITagHelper inner, long id)
        {
            this.scope = scope; Inner = inner;
            Row = new(id, new(inner.GetType().Module.ModuleVersionId, inner.GetType().MetadataToken), Subject(inner.GetType(), nameof(Init), [typeof(TagHelperContext)]),
                Subject(inner.GetType(), nameof(ProcessAsync), [typeof(TagHelperContext), typeof(TagHelperOutput)]),
                SyncProcess(inner.GetType()), false, false, false, false, 0, 0, 0, false, false, false, false, false, false) {
                OutputDelta = new(0, (HelperOutputSlots)31, false, true)
            };
        }
        public int Order => Inner.Order;
        public void Init(TagHelperContext context)
        {
            scope.InitStart(this, context); bool success = false;
            try {
                var native = NativeHelperInvocation.InvokeInit(Inner, context);
                Row = Row with { NativeInit = native }; success = true;
            } finally { scope.InitStop(this, success); }
        }
        public async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
        {
            scope.Start(this, context, output);
            string? name = output.TagName; TagMode mode = output.TagMode;
            // Compare identities only; never retain names/values/content or
            // serialize attribute material into an observation/receipt.
            var attributes = output.Attributes.ToArray(); var content = output.Content;
            using var boundary = HelperOutputBoundary.Capture(output);
            bool success = false;
            try {
                var task = NativeHelperInvocation.InvokeProcess(Inner, context, output, out var native);
                Row = Row with { NativeProcess = native };
                await task; success = true;
            }
            finally { scope.Stop(this, context, output, success, name, mode, attributes, content, boundary.Complete(output)); }
        }
    }
    private sealed class Noop : IHelperLineageScope
    { internal static readonly Noop Instance = new(); public void Complete() { } public void Dispose() { } }
}
