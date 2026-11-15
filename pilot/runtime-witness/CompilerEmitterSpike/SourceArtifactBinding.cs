using System.Collections.Immutable;
using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Razor.Hosting;

namespace Trace.RuntimeWitness.CompilerSpike;

// Internal trusted-host compiler output, not a wire receipt/certificate. Capture
// is called immediately after the actual Razor/semantic compiler emits its PE.
// This proves a fixture rebuild/load relation only, not bank build closure or
// native module-instance, dependency, request, buffer or parser authentication.
internal sealed class GeneratedBuildOutput
{
    private static readonly UTF8Encoding strictUtf8 = new(false, true);
    private readonly byte[] image;
    private readonly ImmutableArray<EmitterSite> sites;
    private readonly byte[] sourceHash;
    private readonly OwnedRazorBuild? build;
    private GeneratedBuildOutput(byte[] image, IReadOnlyList<EmitterSite> sites, string source, OwnedRazorBuild? build = null)
    {
        this.image = (byte[])image.Clone();
        this.sites = sites.ToImmutableArray();
        sourceHash = SHA256.HashData(strictUtf8.GetBytes(source));
        this.build = build;
    }
    internal static GeneratedBuildOutput Capture(byte[] image, IReadOnlyList<EmitterSite> sites, string source)
        => new(image, sites, source);
    internal static GeneratedBuildOutput Capture(byte[] image, IReadOnlyList<EmitterSite> sites, string source, OwnedRazorBuild build)
        => new(image, sites, source, build);
    internal bool IsLive => build == null || build.IsLive;
    internal RazorBuildSubject? ReadBuild() => build?.Read();
    internal bool HasOwnedHelperProfile => build?.HasOwnedHelperProfile == true;
    internal Type? ResolveOwnedHelper(HelperTypeIdentity identity) => build?.ResolveOwnedHelper(identity);
    internal bool MatchesChecksums(IReadOnlyList<RazorSourceChecksumAttribute> checksums, string identifier) =>
        build != null ? build.MatchesChecksums(checksums) : checksums.Count == 1 &&
            checksums[0].Identifier == identifier && MatchesChecksum(checksums[0].ChecksumAlgorithm, checksums[0].Checksum);
    internal bool Matches(string source, IReadOnlyList<EmitterSite> proposed)
    {
        // Reject malformed UTF16 rather than silently hashing replacement bytes
        // that can make distinct source snapshots share the same checksum.
        try {
            return CryptographicOperations.FixedTimeEquals(sourceHash, SHA256.HashData(strictUtf8.GetBytes(source))) &&
                sites.Length == proposed.Count && sites.Where((site, i) => site.Id != proposed[i].Id ||
                    site.Kind != proposed[i].Kind || !site.Spans.SequenceEqual(proposed[i].Spans) ||
                    !site.Helpers.SequenceEqual(proposed[i].Helpers)).Any() == false;
        } catch (EncoderFallbackException) { return false; }
    }

    internal bool MatchesChecksum(string algorithm, string checksum) =>
        string.Equals(algorithm, "SHA256", StringComparison.OrdinalIgnoreCase) &&
        string.Equals(checksum, Convert.ToHexString(sourceHash), StringComparison.OrdinalIgnoreCase);
    internal bool HasOnlyView(string identifier) => sites.Length > 0 ? sites.All(s =>
        !s.Spans.IsEmpty && s.Spans.All(span => span.FilePath == identifier)) : build?.IsNoOutputViewStartFor(identifier) == true;

    internal SourceArtifactBinding LoadPinned(string path)
    {
        if (!IsLive) throw new InvalidOperationException("G8_BUILD_CLOSED");
        var pin = new FileStream(Path.GetFullPath(path), FileMode.Open, FileAccess.Read, FileShare.Read);
        try {
            if (pin.Length != image.Length) throw new InvalidOperationException("SOURCE_ARTIFACT_REBUILD_MISMATCH");
            byte[] actual = new byte[image.Length];
            pin.ReadExactly(actual);
            // Compare the whole emitted image, not MVID, file name, IL alone,
            // generated text resemblance, or an application-provided digest.
            if (!actual.AsSpan().SequenceEqual(image)) throw new InvalidOperationException("SOURCE_ARTIFACT_REBUILD_MISMATCH");
            // Native v1 intentionally stops its process epoch on ANY unload.
            // This bounded fixture is process-scoped: keep loaded modules until
            // process exit; closing a source lease revokes facts/releases only
            // the file pin. Do not weaken the profiler's unload guard to clean up.
            var context = new AssemblyLoadContext(null, isCollectible: false);
            using var stream = new MemoryStream(actual, writable: false);
            var loaded = context.LoadFromStream(stream);
            return new SourceArtifactBinding(this, pin, loaded);
        } catch { pin.Dispose(); throw; }
    }
}

// Fixture-local compiled metadata, never a bank build-closure certificate. The
// source digest is compiler source metadata, not a response/body digest.
internal sealed record CompiledViewSubject(Guid Mvid, int PageTypeToken, int ExecuteToken,
    string Identifier, string ChecksumAlgorithm, string SourceChecksum);

internal sealed class SourceArtifactBinding : IDisposable
{
    private readonly GeneratedBuildOutput output;
    private readonly FileStream pin;
    private readonly object sync = new();
    private bool closed;
    internal Assembly Assembly { get; }
    internal SourceArtifactBinding(GeneratedBuildOutput output, FileStream pin, Assembly assembly)
    { this.output = output; this.pin = pin; Assembly = assembly; }
    internal bool IsLive { get { lock (sync) return !closed && output.IsLive; } }
    internal RazorBuildSubject? ReadBuild() { lock (sync) return !closed ? output.ReadBuild() : null; }
    internal bool TryResolveOwnedHelper(HelperTypeIdentity identity, out Type? type, out bool applies)
    {
        lock (sync) {
            applies = output.HasOwnedHelperProfile;
            type = !closed && output.IsLive && applies ? output.ResolveOwnedHelper(identity) : null;
            return type != null;
        }
    }
    internal bool Matches(Assembly assembly, string source, IReadOnlyList<EmitterSite> sites)
    { lock (sync) return !closed && output.IsLive && ReferenceEquals(Assembly, assembly) && output.Matches(source, sites); }
    internal bool TryDescribe(Type pageType, out CompiledViewSubject? subject)
    {
        lock (sync) {
            subject = null;
            if (closed || !output.IsLive || !ReferenceEquals(pageType.Assembly, Assembly)) return false;
            var items = new RazorCompiledItemLoader().LoadItems(Assembly);
            if (items.Count != 1 || items[0].Type != pageType || items[0].Kind != "mvc.1.0.view") return false;
            var checksums = items[0].Metadata.OfType<RazorSourceChecksumAttribute>().ToArray();
            var primary = checksums.Where(c => c.Identifier == items[0].Identifier).ToArray();
            var method = pageType.GetMethod("ExecuteAsync", BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly);
            if (primary.Length != 1 || method == null || method.ReturnType != typeof(Task) || method.GetParameters().Length != 0 ||
                !output.MatchesChecksums(checksums, items[0].Identifier) ||
                !output.HasOnlyView(items[0].Identifier)) return false;
            subject = new(pageType.Module.ModuleVersionId, pageType.MetadataToken, method.MetadataToken,
                items[0].Identifier, primary[0].ChecksumAlgorithm, primary[0].Checksum.ToLowerInvariant());
            return true;
        }
    }
    public void Dispose()
    {
        lock (sync) {
            if (closed) return;
            closed = true; pin.Dispose();
        }
    }
}
