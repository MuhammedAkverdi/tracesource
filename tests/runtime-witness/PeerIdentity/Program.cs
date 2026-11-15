using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Trace.RuntimeWitness;

internal static class Program
{
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentThread();
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool ImpersonateAnonymousToken(IntPtr thread);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool RevertToSelf();
    [DllImport("advapi32.dll")] static extern uint GetSecurityInfo(IntPtr handle, int kind, uint flags,
        out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);
    [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
    static void Require(bool condition) { if (!condition) throw new InvalidDataException(); }
    static void CheckIdentity()
    {
        using var identity = WindowsIdentity.GetCurrent();
        Require(WindowsPeer.CurrentUserSid() == identity.User!.Value);
    }
    static int Main(string[] args)
    {
        try {
            switch (args[0]) {
                case "process": CheckIdentity(); break;
                case "impersonated":
                    using (var identity = WindowsIdentity.GetCurrent())
                        WindowsIdentity.RunImpersonated(identity.AccessToken, CheckIdentity);
                    break;
                case "anonymous":
                    Require(ImpersonateAnonymousToken(GetCurrentThread()));
                    try {
                        bool rejected = false;
                        try { using var pipe = WindowsPeer.Create("trace-peer-anon-" + Guid.NewGuid().ToString("N")); }
                        catch (InvalidDataException) { rejected = true; }
                        Require(rejected);
                    } finally { Require(RevertToSelf()); }
                    break;
                case "pipe":
                    using (var pipe = WindowsPeer.Create("trace-peer-acl-" + Guid.NewGuid().ToString("N"))) {
                        Require(GetSecurityInfo(pipe.SafePipeHandle.DangerousGetHandle(), 6, 4,
                            out _, out _, out _, out _, out var descriptor) == 0);
                        try {
                            var bytes = new byte[checked((int)GetSecurityDescriptorLength(descriptor))];
                            Marshal.Copy(descriptor, bytes, 0, bytes.Length);
                            var security = new RawSecurityDescriptor(bytes, 0);
                            Require((security.ControlFlags & ControlFlags.DiscretionaryAclProtected) != 0);
                            Require(security.DiscretionaryAcl!.Count == 1);
                            var ace = (CommonAce)security.DiscretionaryAcl[0];
                            using var identity = WindowsIdentity.GetCurrent();
                            Require(ace.SecurityIdentifier == identity.User && ace.AceQualifier == AceQualifier.AccessAllowed &&
                                (ace.AceFlags & AceFlags.Inherited) == 0 && ace.AccessMask == 0x001f01ff);
                        } finally { LocalFree(descriptor); }
                    }
                    break;
                default: return 2;
            }
            Console.WriteLine("PEER_IDENTITY_PASS"); return 0;
        } catch { Console.WriteLine("PEER_IDENTITY_FAIL"); return 1; }
    }
}
