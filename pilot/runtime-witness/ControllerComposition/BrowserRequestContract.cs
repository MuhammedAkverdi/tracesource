namespace Trace.RuntimeWitness.ControllerComposition;

// Shared host-only seam. A complete causal browser candidate is insufficient
// for CertifiedProduct: raw-target/profile/process/transport gates also apply.
internal enum RootState { Pending, Complete, Unverified, Stopped }
internal enum RootAuthority { Unavailable, OwnedFixture, CertifiedProduct }
internal sealed record BrowserRequestIdentity(Guid Session,Guid Interaction,Guid Arm,Guid BrowserTarget,
    Guid Frame,Guid Document,long Generation,Guid RequestInstance,int Attempt,int Hop,Guid ProcessInstance,
    string Trace,string Parent)
{
    public override string ToString()=>"BrowserRequestIdentity(host-only)";
}
internal interface ITrustedBrowserRequest
{
    BrowserRequestIdentity Identity {get;}
    RootAuthority Authority {get;}
    RootState Read();
}
