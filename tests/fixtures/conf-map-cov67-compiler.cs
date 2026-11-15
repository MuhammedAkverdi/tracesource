using System;
using System.IO;
using System.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using Newtonsoft.Json;
class Cov67Compiler {
    class Input { public string source, name, corruptMethod; public string[] references; }
    static void Main() {
        var input = JsonConvert.DeserializeObject<Input>(Console.In.ReadToEnd());
        var c = CSharpCompilation.Create(input.name, new[] { CSharpSyntaxTree.ParseText(input.source) },
            input.references.Select(p => MetadataReference.CreateFromFile(p)),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, optimizationLevel:OptimizationLevel.Release));
        using var stream = new MemoryStream();
        var result = c.Emit(stream);
        if (!result.Success) { Console.Error.WriteLine(string.Join("\n", result.Diagnostics)); Environment.Exit(1); }
        var bytes = stream.ToArray();
        if (input.corruptMethod != null) {
            using var pe = new PEReader(new MemoryStream(bytes));
            var reader = pe.GetMetadataReader();
            var method = reader.MethodDefinitions.Select(h => reader.GetMethodDefinition(h)).Single(m => reader.GetString(m.Name) == input.corruptMethod);
            var section = pe.PEHeaders.SectionHeaders.Single(s => method.RelativeVirtualAddress >= s.VirtualAddress && method.RelativeVirtualAddress < s.VirtualAddress + s.VirtualSize);
            int offset = section.PointerToRawData + method.RelativeVirtualAddress - section.VirtualAddress;
            int header = (bytes[offset] & 3) == 2 ? 1 : (BitConverter.ToUInt16(bytes, offset) >> 12) * 4;
            bytes[offset + header] = 0xff; // Invalid IL; PE metadata and legacy declarations stay readable.
        }
        Console.Write(Convert.ToBase64String(bytes));
    }
}
