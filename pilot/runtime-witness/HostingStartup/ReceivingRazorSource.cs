using Trace.RuntimeWitness.G8ResponseSpike;

namespace Trace.RuntimeWitness.Hosting;

internal static partial class ReceivingHost
{
    // Same authenticated application/receiver lifetime as the existing S2 host.
    // Unsupported customer Views DLLs cannot register an OBSERVED lease here.
    internal static OwnedRazorSourceRegistration? OpenRazorSource(string root, string identifier,
        IReadOnlyList<string> imports, string generatedImage)
    {
        lock (Sync) {
            if (closed || !started || runtime == null || activeApplication?.Live != true || authority?.Live() != true) return null;
            try { return OwnedRazorSourceRegistration.Open(runtime, root, identifier, imports, generatedImage); }
            catch { return null; }
        }
    }
}
