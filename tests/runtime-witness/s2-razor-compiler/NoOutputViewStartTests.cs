using System.Text;
using Microsoft.AspNetCore.Razor.Hosting;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal static class NoOutputViewStartTests
{
    internal static void Run(Action<bool, string> check)
    {
        string root = Path.Combine(Path.GetTempPath(), "trace-g8-viewstart-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(root);
        string path = Path.Combine(root, "_ViewStart.cshtml"), image = Path.Combine(root, "viewstart.dll");
        try {
            File.WriteAllText(path, "@{ Layout = \"_Layout\"; }", new UTF8Encoding(false, true));
            using var build = OwnedRazorBuild.CompileMvcSourceTree(root, "/_ViewStart.cshtml", [], []);
            check(build.IsNoOutputViewStart && build.Sites.IsEmpty && build.Read()?.TransactionState == "PROVEN", "G8_VIEWSTART_NO_OUTPUT_EXACT_LAYOUT");
            File.WriteAllBytes(image, build.Image);
            using var binding = build.LoadPinned(image);
            var page = new RazorCompiledItemLoader().LoadItems(binding.Assembly).Single().Type;
            check(binding.TryDescribe(page, out var compiled) && compiled!.Identifier == "/_ViewStart.cshtml", "G8_VIEWSTART_COMPILED_SOURCE_BOUND");
            build.Dispose(); check(!binding.TryDescribe(page, out _), "G8_VIEWSTART_CLOSED_BUILD_RET"); binding.Dispose();
            foreach (var pair in new[] {
                ("@{ Layout = \"_Layout\"; Layout = \"_Other\"; }", "MULTIPLE_ASSIGNMENTS"),
                ("@{ Layout = Model.ToString(); }", "DYNAMIC_LAYOUT"),
                ("@{ Layout = \"_Layout\"; Output.Write(\"unmapped\"); }", "DIRECT_OUTPUT"),
                ("@{ Layout = \"_Layout\"; }@functions { public void Other() {} }", "EXTRA_METHOD"),
                ("@{ Layout = \"../_Layout\"; }", "RELATIVE_ESCAPE"),
                ("@{ Layout = \"_Layout\"; WriteLiteral(\"unmapped\"); }", "UNWRAPPED_LITERAL") }) {
                File.WriteAllText(path, pair.Item1, new UTF8Encoding(false, true));
                try { using var negative = OwnedRazorBuild.CompileMvcSourceTree(root, "/_ViewStart.cshtml", [], []); check(false, "G8_VIEWSTART_" + pair.Item2 + "_RET"); }
                catch (InvalidOperationException e) { check(e.Message.StartsWith("G8_BUILD_", StringComparison.Ordinal), "G8_VIEWSTART_" + pair.Item2 + "_RET"); }
            }
            File.WriteAllText(Path.Combine(root, "Other.cshtml"), "@{ Layout = \"_Layout\"; }", new UTF8Encoding(false, true));
            try { using var other = OwnedRazorBuild.CompileMvcSourceTree(root, "/Other.cshtml", [], []); check(false, "G8_VIEWSTART_ZERO_SITE_NORMAL_VIEW_RET"); }
            catch (InvalidOperationException e) { check(e.Message == "G8_BUILD_LITERAL_PROFILE_UNSUPPORTED", "G8_VIEWSTART_ZERO_SITE_NORMAL_VIEW_RET"); }
            File.WriteAllText(path, "@{ Layout = \"_Layout\"; }", new UTF8Encoding(false, true));
            using var empty = OwnedRazorBuild.CompileMvcSourceTree(root, "/_ViewStart.cshtml", [], []);
            EmitterRuntime.Reset();
            File.WriteAllBytes(image, empty.Image); using var emptyBinding = empty.LoadPinned(image);
            EmitterRuntime.RegisterBound(emptyBinding, emptyBinding.Assembly, empty.Source, empty.Sites);
            check(EmitterRuntime.Read().Fault, "G8_VIEWSTART_CANNOT_REGISTER_EMPTY_EMITTER");
            EmitterRuntime.Reset();
        } finally { foreach (var f in Directory.GetFiles(root)) File.Delete(f); Directory.Delete(root); }
    }
}
