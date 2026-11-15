using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.ViewEngines;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Trace.RuntimeWitness.G8ResponseSpike;
using Trace.ReceivingRequestSpike;

namespace Trace.RuntimeWitness.Hosting;

// G8 owns its deployment notification; the S2 receiver and completion contract
// remain unchanged. A notification can only install a read prerequisite.
internal static class MvcSourceHostObserver
{
    static readonly List<IDisposable> subscriptions = [];
    static readonly object sync = new();
    [ModuleInitializer]
    internal static void Initialize() {
        subscriptions.Add(DiagnosticListener.AllListeners.Subscribe(new Listeners()));
    }
    sealed class Listeners : IObserver<DiagnosticListener> {
        public void OnNext(DiagnosticListener listener) { if (listener.Name == "Microsoft.Extensions.Hosting") lock (sync) subscriptions.Add(listener.Subscribe(new Events(), n => n == "HostBuilding")); }
        public void OnError(Exception error) { }
        public void OnCompleted() { }
    }
    sealed class Events : IObserver<KeyValuePair<string, object?>> {
        public void OnNext(KeyValuePair<string, object?> value) {
            if (value.Key == "HostBuilding" && value.Value is IHostBuilder builder)
                builder.ConfigureServices((_, services) => ReceivingHost.InstallMvcSource(services));
        }
        public void OnError(Exception error) { }
        public void OnCompleted() { }
    }
}

internal static partial class ReceivingHost
{
    static MvcHostLifetime? mvcSource;
    internal static void InstallMvcSource(IServiceCollection services) {
        lock (Sync) {
            // No generic host, API-only host, unadmitted caller, or notification
            // can replace the customer's engine or issue a source lease.
            if (closed || !initialized || activeApplication?.Live != true ||
                !services.Any(d => d.ServiceType == typeof(Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers.IViewBufferScope))) return;
            var originals = services.Where(s => s.ServiceType == typeof(IRazorViewEngine)).ToArray();
            if (originals.Length != 1) return;
            var original = originals[0];
            services.AddSingleton<FallbackEngine>(p => new((IRazorViewEngine)(original.ImplementationInstance ??
                original.ImplementationFactory?.Invoke(p) ?? ActivatorUtilities.CreateInstance(p, original.ImplementationType!))));
            services.AddSingleton<MvcHostLifetime>(p => OpenMvcSource(p));
            OwnedMvcRazorRegistration.ConfigureServices(services, p => p.GetRequiredService<MvcHostLifetime>().Registration);
            var owned = services.Single(s => s.ServiceType == typeof(IRazorViewEngine));
            services.Remove(owned);
            services.AddSingleton<IRazorViewEngine>(p => {
                try { return (IRazorViewEngine)owned.ImplementationFactory!(p); }
                catch (InvalidOperationException) { return p.GetRequiredService<FallbackEngine>().Engine; }
            });
            var composite = services.Single(s => s.ServiceType == typeof(ICompositeViewEngine)); services.Remove(composite);
            services.AddSingleton<ICompositeViewEngine>(p => new MvcComposite(p.GetRequiredService<IRazorViewEngine>()));
        }
    }
    static MvcHostLifetime OpenMvcSource(IServiceProvider provider) {
        lock (Sync) {
            var receiver = provider.GetRequiredService<ReceivingRequestRuntime>();
            if (closed || runtime != receiver || activeApplication?.Live != true || authority?.Live() != true || mvcSource != null)
                throw new InvalidOperationException("G8_MVC_AUTHENTICATED_HOST_UNAVAILABLE");
            var environment = provider.GetRequiredService<IWebHostEnvironment>();
            var application = activeApplication.Assembly;
            if (environment.ApplicationName != application.GetName().Name)
                throw new InvalidOperationException("G8_MVC_APPLICATION_IDENTITY_MISMATCH");
            var root = Path.GetFullPath(environment.ContentRootPath);
            var parts = provider.GetRequiredService<ApplicationPartManager>().ApplicationParts.OfType<AssemblyPart>()
                .Select(p => p.Assembly).Append(application).Distinct().ToArray();
            // Source roots are discovered inside the actual application's local
            // project group; every accepted span still needs compiler checksum,
            // output bytes and the independent live source snapshot equality.
            var roots = new List<string> { root };
            foreach (var part in parts.Where(p => p != application)) {
                string projectName = part.GetName().Name!;
                string parent = Path.GetDirectoryName(root)!, group = Path.GetDirectoryName(parent)!;
                var candidates = new List<string> { Path.Combine(parent, projectName) };
                candidates.AddRange(Directory.GetDirectories(group, "*", new EnumerationOptions {
                    AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = false
                }).Select(p => Path.Combine(p, projectName)));
                var matches = candidates.Where(p => Directory.Exists(Path.Combine(p, "Views")) &&
                    File.Exists(Path.Combine(p, projectName + ".csproj"))).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
                if (matches.Length > 1) throw new InvalidOperationException("G8_MVC_SOURCE_PROJECT_AMBIGUOUS");
                if (matches.Length == 1) roots.Add(matches[0]);
            }
            var sources = new List<OwnedMvcRazorRegistration.Source>();
            foreach (var project in roots) {
                string views = Path.Combine(project, "Views");
                if (!Directory.Exists(views)) continue;
                var files = Directory.GetFiles(views, "*.cshtml", new EnumerationOptions {
                    RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = false
                });
                foreach (var file in files.Where(f => Path.GetFileName(f) != "_ViewImports.cshtml")) {
                    var imports = files.Where(f => Path.GetFileName(f) == "_ViewImports.cshtml" &&
                        file.StartsWith(Path.GetDirectoryName(f)! + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        .OrderBy(f => f.Length).Select(f => "/" + Path.GetRelativePath(project, f).Replace('\\', '/')).ToArray();
                    sources.Add(new(project, "/" + Path.GetRelativePath(project, file).Replace('\\', '/'), imports));
                }
            }
            // Load the admitted application's declared dependencies through the
            // CLR's pinned default-context loader; never select a caller DLL.
            foreach (var part in parts) foreach (var name in part.GetReferencedAssemblies()) Assembly.Load(name);
            var referenceAssemblies = AppDomain.CurrentDomain.GetAssemblies().Where(a => !a.IsDynamic && !string.IsNullOrEmpty(a.Location) &&
                string.Equals(Path.GetDirectoryName(a.Location), Path.GetDirectoryName(application.Location), StringComparison.OrdinalIgnoreCase)).ToArray();
            var references = referenceAssemblies.Where(a => a != typeof(ReceivingHost).Assembly && a.GetName().Name != "TraceRuntimeWitnessHook")
                .Select(a => a.Location).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            string output = Path.Combine(Path.GetTempPath(), "trace-g8-mvc-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(output);
            try {
                var registration = OwnedMvcRazorRegistration.Open(receiver, sources, references, output);
                var lifetime = new MvcHostLifetime(registration, output);
                try {
                    var admitted = activeApplication;
                    lifetime.Channel = new(admitted.Session, admitted.ProcessInstance, registration,
                        () => { lock (Sync) return !closed && started && ReferenceEquals(runtime, receiver) &&
                            ReferenceEquals(activeApplication, admitted) && admitted.Live && authority?.Live() == true; });
                    return mvcSource = lifetime;
                } catch { lifetime.Dispose(); throw; }
            } catch { if (Directory.Exists(output) && !Directory.EnumerateFileSystemEntries(output).Any()) Directory.Delete(output); throw; }
        }
    }
    sealed record FallbackEngine(IRazorViewEngine Engine);
    sealed class MvcComposite(IRazorViewEngine engine) : ICompositeViewEngine {
        public IReadOnlyList<IViewEngine> ViewEngines => [engine];
        public ViewEngineResult FindView(ActionContext context, string name, bool main) => engine.FindView(context, name, main);
        public ViewEngineResult GetView(string? executing, string name, bool main) => engine.GetView(executing, name, main);
    }
    internal sealed class MvcHostLifetime(OwnedMvcRazorRegistration registration, string output) : IDisposable {
        internal OwnedMvcRazorRegistration Registration => registration;
        internal MvcSourceChannel? Channel;
        public void Dispose() {
            Channel?.Dispose(); registration.Dispose();
            // Delete only files in this explicitly created private output directory.
            foreach (var file in Directory.GetFiles(output, "*.dll")) try { File.Delete(file); } catch (IOException) { }
            if (!Directory.EnumerateFileSystemEntries(output).Any()) Directory.Delete(output);
        }
    }
}
