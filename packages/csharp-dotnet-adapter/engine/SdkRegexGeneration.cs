
// Shared by the authority probe and both analysis/verification compilations.
// Only the exact installed Microsoft SDK binary can be loaded. NuGet/customer
// analyzer assemblies are never passed to this entry point.
internal static class SdkRegexGeneration
{
    internal const string Hash = "6388f4e1ce1e553177f4bfbdec40ec3dbbf286eae5b45f48032e9ca1958589bf";
    internal static string Sha(byte[] bytes) => System.Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant();
    // Shared compiler option construction; the verifier must never regenerate
    // the same incorrect source by independently falling back to defaults.
    internal static Microsoft.CodeAnalysis.CSharp.CSharpCommandLineArguments Options(Newtonsoft.Json.Linq.JObject input)
    {
        var receipt = input["compilerOptions"] as Newtonsoft.Json.Linq.JObject;
        var args = receipt?["arguments"] as Newtonsoft.Json.Linq.JArray;
        if ((string)receipt?["authority"] != "MSBUILD_CSC_OPTIONS" || args == null || args.Count == 0 ||
            args.Any(a => a.Type != Newtonsoft.Json.Linq.JTokenType.String ||
                !System.Text.RegularExpressions.Regex.IsMatch((string)a,
                    @"^-(?:noconfig|nostdlib\+|target:(?:library|exe|winexe)|langversion:\d+(?:\.0)?|define:[A-Za-z0-9_;]*|(?:unsafe|checked|optimize|deterministic|warnaserror)[+-]|nullable:(?:enable|disable|warnings|annotations)|platform:[a-z0-9]+|warn:\d+|(?:nowarn|warnaserror|warnaserror-):[A-Za-z0-9,]+|main:[A-Za-z0-9_.]+|doc:__trace_documentation__\.xml)$")))
            throw new System.InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: COMPILER_OPTIONS_UNPROVEN");
        var parsed = Microsoft.CodeAnalysis.CSharp.CSharpCommandLineParser.Default.Parse(
            args.Values<string>().Concat(new[] { "-out:" + (string)input["assemblyName"] + ".dll", "__trace_input__.cs" }),
            System.Environment.CurrentDirectory, sdkDirectory: null);
        var context = input["parseOptions"] as Newtonsoft.Json.Linq.JObject;
        if (parsed.Errors.Any(e => e.Severity == Microsoft.CodeAnalysis.DiagnosticSeverity.Error) ||
            !Microsoft.CodeAnalysis.CSharp.LanguageVersionFacts.TryParse((string)context?["languageVersion"], out var language) ||
            parsed.ParseOptions.SpecifiedLanguageVersion != language ||
            !parsed.ParseOptions.PreprocessorSymbolNames.OrderBy(s => s).SequenceEqual(
                ((Newtonsoft.Json.Linq.JArray)context["preprocessorSymbols"]).Values<string>().OrderBy(s => s)) ||
            (string)input["outputKind"] != (parsed.CompilationOptions.OutputKind == Microsoft.CodeAnalysis.OutputKind.DynamicallyLinkedLibrary ? "library" :
                parsed.CompilationOptions.OutputKind == Microsoft.CodeAnalysis.OutputKind.ConsoleApplication ? "exe" : "winexe"))
            throw new System.InvalidOperationException("ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED: COMPILER_OPTIONS_UNPROVEN");
        return parsed;
    }
    internal static Microsoft.CodeAnalysis.CSharp.CSharpCompilation Run(
        Microsoft.CodeAnalysis.CSharp.CSharpCompilation compilation, Newtonsoft.Json.Linq.JObject descriptor,
        Microsoft.CodeAnalysis.CSharp.CSharpParseOptions options, out Newtonsoft.Json.Linq.JArray sources)
    {
        sources = new Newtonsoft.Json.Linq.JArray();
        if (descriptor == null) return compilation;
        var path = System.IO.Path.GetFullPath((string)descriptor["path"]);
        var runtime = System.Runtime.InteropServices.RuntimeEnvironment.GetRuntimeDirectory();
        var packs = System.IO.Path.GetFullPath(System.IO.Path.Combine(runtime, "../../../packs"));
        var relative = System.IO.Path.GetRelativePath(packs, path).Replace('\\', '/');
        if (!System.Text.RegularExpressions.Regex.IsMatch(relative,
            @"^Microsoft\.NETCore\.App\.Ref/9\.0\.20/analyzers/dotnet/cs/System\.Text\.RegularExpressions\.Generator\.dll$"))
            throw new System.InvalidOperationException("REFERENCE_PATH_GENERATION_UNSUPPORTED");
        for (var parent = path; parent != System.IO.Path.GetDirectoryName(packs); parent = System.IO.Path.GetDirectoryName(parent)) {
            if (parent == null || (System.IO.File.GetAttributes(parent) & System.IO.FileAttributes.ReparsePoint) != 0)
                throw new System.InvalidOperationException("REFERENCE_PATH_GENERATION_UNSUPPORTED");
        }
        var bytes = System.IO.File.ReadAllBytes(path);
        if ((string)descriptor["sha256"] != Hash || Sha(bytes) != Hash)
            throw new System.InvalidOperationException("REFERENCE_PATH_HASH_CHANGED");
        var assembly = System.Reflection.Assembly.Load(bytes);
        var generator = (Microsoft.CodeAnalysis.IIncrementalGenerator)System.Activator.CreateInstance(
            assembly.GetType("System.Text.RegularExpressions.Generator.RegexGenerator", true));
        Microsoft.CodeAnalysis.GeneratorDriver driver = Microsoft.CodeAnalysis.CSharp.CSharpGeneratorDriver.Create(
            new[] { Microsoft.CodeAnalysis.GeneratorExtensions.AsSourceGenerator(generator) }, parseOptions: options);
        driver = driver.RunGeneratorsAndUpdateCompilation(compilation, out var updated, out var diagnostics);
        var result = driver.GetRunResult();
        if (diagnostics.Any(d => d.Severity == Microsoft.CodeAnalysis.DiagnosticSeverity.Error) ||
            result.Results.Any(r => r.Exception != null) ||
            result.Diagnostics.Any(d => d.Severity == Microsoft.CodeAnalysis.DiagnosticSeverity.Error))
            throw new System.InvalidOperationException("REFERENCE_PATH_GENERATION_UNSUPPORTED");
        var generatedTrees = result.GeneratedTrees.ToHashSet();
        if (generatedTrees.Count == 0 || updated.GetDiagnostics().Any(d => d.Severity == Microsoft.CodeAnalysis.DiagnosticSeverity.Error &&
            (generatedTrees.Contains(d.Location.SourceTree) || d.Id == "CS8795")))
            throw new System.InvalidOperationException("REFERENCE_PATH_GENERATION_UNSUPPORTED");
        foreach (var generated in result.Results.SelectMany(r => r.GeneratedSources).OrderBy(s => s.HintName, System.StringComparer.Ordinal)) {
            var content = generated.SourceText.ToString();
            if (generated.SyntaxTree.GetDiagnostics().Any(d => d.Severity == Microsoft.CodeAnalysis.DiagnosticSeverity.Error))
                throw new System.InvalidOperationException("REFERENCE_PATH_GENERATION_UNSUPPORTED");
            sources.Add(new Newtonsoft.Json.Linq.JObject {
                ["path"] = "__trace_sdk_regex__/" + generated.HintName,
                ["content"] = content, ["sha256"] = Sha(System.Text.Encoding.UTF8.GetBytes(content)),
                ["generatorSha256"] = Hash, ["authority"] = "SDK_REGEX_GENERATOR_DRIVER"
            });
        }
        return (Microsoft.CodeAnalysis.CSharp.CSharpCompilation)updated;
    }
}
