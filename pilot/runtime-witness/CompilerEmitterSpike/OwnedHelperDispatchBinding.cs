using System.Collections.Immutable;
using System.Reflection;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Razor.TagHelpers;

namespace Trace.RuntimeWitness.CompilerSpike;

internal sealed record OwnedHelperDispatchMethod(string Role, string ReferenceSha256,
    string MetadataSha256, OwnedHelperManagedMethod Method);
internal sealed record OwnedHelperDispatchSubject(ImmutableArray<OwnedHelperDispatchMethod> Methods)
{
    internal string State => "PROVEN";
    internal string Code => "G8_HELPER_INTERFACE_DISPATCH_MANAGED_IL_EQUAL";
    internal string Coverage => "INTERFACE_TARGETS_AND_EXACT_FRAMEWORK_SYNC_DISPATCH_ONLY";
    internal bool NativeExecutionCertified => false;
    internal bool DependencyClosureCertified => false;
}

// Actual CLR interface mapping and the selected managed method bodies only.
// Async overrides' internal calls, JIT/native execution and arbitrary output
// producers cannot be inferred from a method map or matching IL.
internal static class OwnedHelperDispatchBinding
{
    internal static (string Role, MethodInfo Method)[] Targets(Type type)
    {
        if (!typeof(ITagHelper).IsAssignableFrom(type) || type.IsAbstract || type.ContainsGenericParameters)
            throw new InvalidOperationException("G8_BUILD_HELPER_DISPATCH_UNAVAILABLE");
        var map = type.GetInterfaceMap(typeof(ITagHelperComponent));
        MethodInfo Target(string name) => map.TargetMethods[Array.FindIndex(map.InterfaceMethods, m => m.Name == name)];
        var processAsync = Target(nameof(ITagHelperComponent.ProcessAsync));
        var targets = new List<(string, MethodInfo)> {
            ("ORDER", Target("get_Order")), ("INIT", Target(nameof(ITagHelperComponent.Init))),
            ("PROCESS_ASYNC", processAsync)
        };
        // Match RazorHelperLineage.SyncProcess: only this exact framework base
        // method establishes the virtual sync dispatch. Overrides are opaque.
        if (processAsync.DeclaringType == typeof(TagHelper)) {
            var process = SyncTarget(type);
            targets.Add(("PROCESS", process));
        }
        return targets.ToArray();
    }

    internal static MethodInfo SyncTarget(Type type)
    {
        var root = typeof(TagHelper).GetMethod(nameof(TagHelper.Process), [typeof(TagHelperContext), typeof(TagHelperOutput)])!;
        for (Type? current = type; current != null; current = current.BaseType) {
            var matches = current.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly)
                .Where(m => m.IsVirtual && m.GetBaseDefinition() == root).ToArray();
            if (matches.Length == 1) return matches[0];
            if (matches.Length > 1) break;
        }
        throw new InvalidOperationException("G8_BUILD_HELPER_DISPATCH_UNAVAILABLE");
    }

    internal static OwnedHelperDispatchSubject? Read(Type type, ImmutableDictionary<Module, byte[]> images)
    {
        try {
            var rows = ImmutableArray.CreateBuilder<OwnedHelperDispatchMethod>();
            foreach (var (role, method) in Targets(type)) {
                if (!images.TryGetValue(method.Module, out var image) ||
                    OwnedHelperManagedBinding.ReadMethod(method, image) is not { } binding || binding.Methods.Length != 1)
                    return null;
                rows.Add(new(role, Convert.ToHexString(SHA256.HashData(image)).ToLowerInvariant(),
                    binding.MetadataSha256, binding.Methods[0]));
            }
            return new(rows.ToImmutable());
        } catch (Exception e) when (e is ArgumentException or InvalidOperationException or NotSupportedException or
            TypeLoadException or MissingMethodException or IndexOutOfRangeException) { return null; }
    }
}
