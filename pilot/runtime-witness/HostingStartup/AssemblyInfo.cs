using System.Runtime.CompilerServices;

// Access is a deployment seam, not capability authority. Actual startup,
// Receiver peer, image pins and source rebuild still have to pass admission.
[assembly: InternalsVisibleTo("TraceRuntimeWitnessS2Bootstrap")]
[assembly: InternalsVisibleTo("TRACE_BROWSER")]
[assembly: InternalsVisibleTo("RuntimeWitnessProductFixture")]
