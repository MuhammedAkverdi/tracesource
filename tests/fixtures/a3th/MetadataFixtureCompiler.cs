// Trusted synthetic test fixture compiler. Compiles bytes; never loads emitted DLLs.
using System;
using System.IO;
using System.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Newtonsoft.Json;
class MetadataFixtureCompiler {
    class Request { public string name; public string text; public string referenceDir; public string facadeDir; public string[] references; }
    static int Main() {
        var request=JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());
        var references=Directory.GetFiles(request.referenceDir,"*.dll").Concat(Directory.GetFiles(request.facadeDir,"*.dll"))
            .Select(f=>(MetadataReference)MetadataReference.CreateFromFile(f));
        foreach(var image in request.references??Array.Empty<string>()) references=references.Append(MetadataReference.CreateFromImage(
            System.Collections.Immutable.ImmutableArray.CreateRange(Convert.FromBase64String(image))));
        var compilation=CSharpCompilation.Create(request.name,new[]{CSharpSyntaxTree.ParseText(request.text)},references,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary,deterministic:true));
        using var bytes=new MemoryStream();var result=compilation.Emit(bytes);
        if(!result.Success) {Console.Error.Write(string.Join(",",result.Diagnostics.Where(d=>d.Severity==DiagnosticSeverity.Error).Select(d=>d.Id)));return 1;}
        Console.Write(Convert.ToBase64String(bytes.ToArray()));return 0;
    }
}
