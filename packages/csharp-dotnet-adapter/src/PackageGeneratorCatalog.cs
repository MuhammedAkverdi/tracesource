// Inspect ECMA-335 metadata only. Never load or execute a customer assembly.
using System;
using System.IO;
using System.Collections.Generic;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;

class PackageGeneratorCatalog {
    static MetadataReader reader;
    static HashSet<EntityHandle> visiting = new HashSet<EntityHandle>();
    static bool Safe(EntityHandle handle, bool parent = false) {
        if (handle.IsNil) return true;
        if (!visiting.Add(handle)) return false;
        try {
            if (handle.Kind == HandleKind.TypeDefinition) {
                var type = reader.GetTypeDefinition((TypeDefinitionHandle)handle);
                if (!Safe(type.BaseType, true)) return false;
                foreach (var item in type.GetInterfaceImplementations())
                    if (!Safe(reader.GetInterfaceImplementation(item).Interface)) return false;
                return true;
            }
            if (handle.Kind != HandleKind.TypeReference) return false;
            var reference = reader.GetTypeReference((TypeReferenceHandle)handle);
            var name = reader.GetString(reference.Namespace) + "." + reader.GetString(reference.Name);
            if (name == "Microsoft.CodeAnalysis.ISourceGenerator" || name == "Microsoft.CodeAnalysis.IIncrementalGenerator") return false;
            if (reference.ResolutionScope.Kind != HandleKind.AssemblyReference) return false;
            var assembly = reader.GetString(reader.GetAssemblyReference((AssemblyReferenceHandle)reference.ResolutionScope).Name);
            // Unknown external ancestry can inherit a generator interface.
            if (parent && name == "Microsoft.CodeAnalysis.Diagnostics.DiagnosticAnalyzer" && assembly == "Microsoft.CodeAnalysis") return true;
            return (name == "System.Object" || name == "System.ValueType" || name == "System.Enum" ||
                name == "System.IDisposable" || name == "System.IAsyncDisposable" || name == "System.IComparable" || name == "System.ICloneable") &&
                (assembly == "System.Runtime" || assembly == "mscorlib" || assembly == "netstandard");
        } finally { visiting.Remove(handle); }
    }
    static int Main() {
        try {
            using var stream = new MemoryStream(Convert.FromBase64String(Console.In.ReadToEnd()));
            using var pe = new PEReader(stream);
            if (!pe.HasMetadata || pe.PEHeaders.CorHeader == null) throw new InvalidDataException();
            reader = pe.GetMetadataReader();
            if (!reader.IsAssembly) throw new InvalidDataException();
            foreach (var type in reader.TypeDefinitions) if (!Safe(type)) { Console.Write("UNVERIFIED"); return 0; }
            Console.Write("INERT"); return 0;
        } catch { Console.Write("UNVERIFIED"); return 0; }
    }
}
