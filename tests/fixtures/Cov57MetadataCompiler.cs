using System;
using System.IO;
using System.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Newtonsoft.Json.Linq;

// Test metadata producer only. Never runs the emitted assembly.
class Cov57MetadataCompiler {
    static void Main() {
        Console.InputEncoding = new System.Text.UTF8Encoding(false);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        var input = JObject.Parse(Console.In.ReadToEnd());
        var refs = ((JArray)input["references"]).Select(r => MetadataReference.CreateFromFile((string)r));
        var compilation = CSharpCompilation.Create((string)input["name"],
            new[] { CSharpSyntaxTree.ParseText((string)input["source"]) }, refs,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        using var stream = new MemoryStream();
        var result = compilation.Emit(stream);
        if (!result.Success) throw new Exception(string.Join("\n", result.Diagnostics));
        Console.Write(Convert.ToBase64String(stream.ToArray()));
    }
}
