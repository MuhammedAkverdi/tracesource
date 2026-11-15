extern alias G8Host;
using G8Host::Trace.RuntimeWitness.G8ResponseSpike;

namespace Trace.Browser.Trace;

// Standard browser session adapter. It consumes the authenticated launch path,
// never a driver locator, exported receipt or capability flag.
internal sealed class RuntimeWitnessMvcSourceSession : MvcSourceRegistration
{
    RuntimeWitnessProductIngress? ingress;
    MvcSourceClient? channel;
    RuntimeWitnessBrowserLaunch? bound;
    bool closed;
    internal override string Diagnostic => channel?.Diagnostic ?? "G8_MVC_AUTHENTICATED_SESSION_REQUIRED";
    internal void Bind(RuntimeWitnessBrowserLaunch launch) {
        if (closed) return;
        if (bound == launch && ingress?.Read() == true) return;
        channel?.Dispose(); ingress?.Dispose(); channel = null; ingress = null; bound = null;
        try {
            var owner = RuntimeWitnessProductIngress.Open(launch);
            ingress = owner;
            channel = new(launch.Session, launch.Process, launch.Pid, long.Parse(launch.Ticks, System.Globalization.CultureInfo.InvariantCulture),
                () => !closed && ReferenceEquals(ingress, owner) && owner.Read());
            bound = launch;
        } catch { ingress?.Dispose(); ingress = null; }
    }
    internal override Proof? VerifyResponse(ReadOnlySpan<byte> bytes) => !closed && ingress?.Read() == true ? channel?.VerifyResponse(bytes) : null;
    internal void Unbind() { channel?.Dispose(); ingress?.Dispose(); channel = null; ingress = null; bound = null; }
    public override void Dispose() { closed = true; Unbind(); }
}
