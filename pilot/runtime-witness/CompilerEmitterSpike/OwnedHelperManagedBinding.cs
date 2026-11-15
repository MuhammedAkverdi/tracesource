using System.Collections.Immutable;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Security.Cryptography;

namespace Trace.RuntimeWitness.CompilerSpike;

internal sealed record OwnedHelperManagedMethod(Guid Mvid, int MethodToken, string IlSha256);
internal sealed record OwnedHelperManagedSubject(string MetadataSha256,
    ImmutableArray<OwnedHelperManagedMethod> Methods)
{
    internal string State => "PROVEN";
    internal string Code => "G8_HELPER_CLR_METADATA_AND_DECLARED_IL_EQUAL";
    internal string Coverage => "DECLARED_METHODS_AND_NESTED_TYPES_ONLY";
    internal bool NativeExecutionCertified => false;
    internal bool DependencyClosureCertified => false;
}

// Used by the live compiler transaction with its own pinned reference bytes.
// Reflection IL and raw CLR metadata are managed observations, not a proof of
// executing JIT/native code, inherited methods or arbitrary dependencies.
internal static class OwnedHelperManagedBinding
{
    internal static OwnedHelperManagedSubject? Read(Type type, byte[] referenceImage) => ReadCore(type, referenceImage, null);
    // Exact selected dispatch body, including an inherited framework method.
    // The private build supplies the same pinned reference bytes; no method is invoked.
    internal static OwnedHelperManagedSubject? ReadMethod(MethodInfo method, byte[] referenceImage) =>
        method.DeclaringType is Type type ? ReadCore(type, referenceImage, method) : null;
    private static unsafe OwnedHelperManagedSubject? ReadCore(Type type, byte[] referenceImage, MethodInfo? selected)
    {
        try {
            var module = type.Module;
            var assembly = type.Assembly;
            if (!ReferenceEquals(module, assembly.ManifestModule) || assembly.IsDynamic ||
                !assembly.TryGetRawMetadata(out byte* pointer, out int length) || length <= 0) return null;
            using var pe = new PEReader(new MemoryStream(referenceImage, false));
            var metadata = pe.GetMetadataReader();
            var expected = pe.GetMetadata().GetContent();
            if (!new ReadOnlySpan<byte>(pointer, length).SequenceEqual(expected.AsSpan()) ||
                module.ModuleVersionId != metadata.GetGuid(metadata.GetModuleDefinition().Mvid)) return null;
            var methods = ImmutableArray.CreateBuilder<OwnedHelperManagedMethod>();
            const BindingFlags flags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance |
                BindingFlags.Static | BindingFlags.DeclaredOnly;
            bool Bind(Type current) {
                if (!ReferenceEquals(current.Module, module)) return false;
                var declared = selected != null ? new MethodBase[] { selected } :
                    current.GetMethods(flags).Cast<MethodBase>().Concat(current.GetConstructors(flags));
                if (selected == null && current.TypeInitializer is MethodBase initializer) declared = declared.Append(initializer);
                foreach (var method in declared.DistinctBy(m => m.MetadataToken).OrderBy(m => m.MetadataToken)) {
                    var handle = MetadataTokens.Handle(method.MetadataToken);
                    if (handle.Kind != HandleKind.MethodDefinition) return false;
                    var definition = metadata.GetMethodDefinition((MethodDefinitionHandle)handle);
                    if (definition.RelativeVirtualAddress == 0 || method.GetMethodBody() is not MethodBody actual) return false;
                    var body = pe.GetMethodBody(definition.RelativeVirtualAddress);
                    var il = actual.GetILAsByteArray();
                    if (il == null || !il.AsSpan().SequenceEqual(body.GetILBytes()) ||
                        actual.MaxStackSize != body.MaxStack || actual.InitLocals != body.LocalVariablesInitialized ||
                        actual.LocalSignatureMetadataToken != (body.LocalSignature.IsNil ? 0 : MetadataTokens.GetToken(body.LocalSignature)) ||
                        actual.ExceptionHandlingClauses.Count != body.ExceptionRegions.Length) return false;
                    for (int i = 0; i < body.ExceptionRegions.Length; i++) {
                        var region = body.ExceptionRegions[i];
                        var clause = actual.ExceptionHandlingClauses[i];
                        if ((int)clause.Flags != (int)region.Kind || clause.TryOffset != region.TryOffset ||
                            clause.TryLength != region.TryLength || clause.HandlerOffset != region.HandlerOffset ||
                            clause.HandlerLength != region.HandlerLength ||
                            region.Kind == ExceptionRegionKind.Filter && clause.FilterOffset != region.FilterOffset ||
                            region.Kind == ExceptionRegionKind.Catch &&
                                (!ReferenceEquals(clause.CatchType, module.ResolveType(MetadataTokens.GetToken(region.CatchType))))) return false;
                    }
                    methods.Add(new(module.ModuleVersionId, method.MetadataToken,
                        Convert.ToHexString(SHA256.HashData(il)).ToLowerInvariant()));
                }
                return selected != null || current.GetNestedTypes(flags).OrderBy(t => t.MetadataToken).All(Bind);
            }
            if (!Bind(type) || methods.Count == 0) return null;
            return new(Convert.ToHexString(SHA256.HashData(expected.AsSpan())).ToLowerInvariant(), methods.ToImmutable());
        } catch (Exception e) when (e is BadImageFormatException or ArgumentException or InvalidOperationException or
            NotSupportedException or TypeLoadException or MissingMethodException or IOException) { return null; }
    }
}
