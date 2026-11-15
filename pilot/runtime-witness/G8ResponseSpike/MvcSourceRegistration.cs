namespace Trace.RuntimeWitness.G8ResponseSpike;

// A live read interface. Only the local emitter owner or the authenticated G8
// channel can construct a proof; serialized observations are not issuers.
internal abstract class MvcSourceRegistration : IDisposable
{
    internal sealed record Peer(int ServerPid, long ServerTicks, int ClientPid, long ClientTicks,
        string ServerAddress, int ServerPort, string ClientAddress, int ClientPort);
    internal sealed record Mapping(OwnedMvcRazorRegistration.Opening Opening, int StartLine, int StartColumn, int EndLine, int EndColumn);
    internal abstract string Diagnostic { get; }
    internal abstract Proof? VerifyResponse(ReadOnlySpan<byte> bytes);
    public abstract void Dispose();
    internal abstract class Proof
    {
        internal abstract bool Current { get; }
        internal abstract bool SameTicket(Proof other);
        internal abstract Peer? Transport { get; }
        internal abstract Mapping? MapOpening(long start, long length);
    }
    internal sealed class Local(OwnedMvcRazorRegistration owner) : MvcSourceRegistration
    {
        internal override string Diagnostic => owner.Diagnostic;
        internal override Proof? VerifyResponse(ReadOnlySpan<byte> bytes) => owner.VerifyResponse(bytes) is { } proof ? new LocalProof(proof) : null;
        public override void Dispose() { } // borrowed registration
        internal sealed class LocalProof : Proof
        {
            readonly OwnedMvcRazorRegistration.Proof proof;
            internal LocalProof(OwnedMvcRazorRegistration.Proof proof) { this.proof = proof; }
            internal override bool Current => proof.Current;
            internal override bool SameTicket(Proof other) => other is LocalProof p && proof.SameTicket(p.proof);
            internal override Peer? Transport => proof.DocumentSocket;
            internal override Mapping? MapOpening(long start, long length) => Map(proof, start, length);
        }
    }
    internal static Mapping? Map(OwnedMvcRazorRegistration.Proof proof, long start, long length)
    {
        var opening = proof.MapOpening(start, length);
        var text = opening == null ? null : proof.SourceText(opening.Identifier);
        if (opening == null || text == null || !proof.Current) return null;
        static (int Line, int Column) Position(string text, int offset) {
            int line = 1, last = -1;
            for (int i = 0; i < offset; i++) if (text[i] == '\n') { line++; last = i; }
            return (line, offset - last - 1);
        }
        var a = Position(text, opening.SourceStart); var b = Position(text, opening.SourceStart + opening.SourceLength);
        return new(opening, a.Line, a.Column, b.Line, b.Column);
    }
}
