using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32.SafeHandles;

namespace Trace.Browser.Trace;

// Host-created COM target + fresh, exclusive profile + actual child process.
// The async read is deliberately not a cached authority boolean. No constructor
// accepts a PID, target JSON, existing environment, path or receipt from a caller.
internal sealed class RuntimeWitnessOwnedBrowserTarget : IDisposable
{
    readonly SessionProfile profile;
    readonly SafeFileHandle directory;
    readonly long earliest = DateTime.UtcNow.Ticks;
    readonly int host = Environment.ProcessId;
    readonly long hostTicks = Ticks(Environment.ProcessId);
    CoreWebView2? core;
    Process? browser;
    long browserTicks;
    string? target;
    bool revoked;
    internal CoreWebView2Environment EnvironmentInstance { get; private set; } = null!;
    internal Guid Instance { get; } = Guid.NewGuid();

    RuntimeWitnessOwnedBrowserTarget(SessionProfile profile)
    {
        this.profile = profile;
        if (!profile.ClaimWitnessLaunch() || Directory.EnumerateFileSystemEntries(profile.Path).Any() || !PlainPath(profile.Path))
            throw Refused();
        // Deny deletion/rename of the actual profile directory for this lifetime.
        directory = CreateFile(profile.Path, 0x80, 3, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
        if (directory.IsInvalid) { directory.Dispose(); throw Refused(); }
    }
    internal static async Task<RuntimeWitnessOwnedBrowserTarget> CreateAsync(SessionProfile profile)
    {
        var lease = new RuntimeWitnessOwnedBrowserTarget(profile);
        try {
            lease.EnvironmentInstance = await CoreWebView2Environment.CreateAsync(null, profile.Path,
                new CoreWebView2EnvironmentOptions { ExclusiveUserDataFolderAccess = true });
            if (!lease.ProfileLive()) throw Refused();
            lease.EnvironmentInstance.BrowserProcessExited += lease.OnExit;
            return lease;
        } catch { lease.Dispose(); throw Refused(); }
    }
    internal async Task<bool> BindAsync(CoreWebView2 candidate)
    {
        if (revoked || core != null) return false;
        try {
            if (!ProfileLive() || !SamePath(candidate.Environment.UserDataFolder, profile.Path)) return Revoke();
            var pid = checked((int)candidate.BrowserProcessId);
            var process = Process.GetProcessById(pid);
            try {
                var ticks = process.StartTime.ToUniversalTime().Ticks;
                if (process.HasExited || ticks < earliest || Parent(pid) != host || Ticks(host) != hostTicks ||
                    !EnvironmentInstance.GetProcessInfos().Any(p => p.ProcessId == pid && p.Kind == CoreWebView2ProcessKind.Browser))
                    return Revoke();
                core = candidate; browser = process; browserTicks = ticks; process = null!;
            } finally { process?.Dispose(); }
            using var json = JsonDocument.Parse(await candidate.CallDevToolsProtocolMethodAsync("Target.getTargetInfo", "{}"));
            target = Target(json.RootElement);
            return target != null && await ReadAsync(candidate);
        } catch { return Revoke(); }
    }
    internal async Task<bool> ReadAsync(CoreWebView2 candidate)
    {
        try {
            if (!LocalLive(candidate)) return Revoke();
            using var json = JsonDocument.Parse(await candidate.CallDevToolsProtocolMethodAsync("Target.getTargetInfo", "{}"));
            if (Target(json.RootElement) != target || !LocalLive(candidate)) return Revoke();
            return true;
        } catch { return Revoke(); }
    }
    // Synchronous publication fence for a receipt already checked through CDP.
    // Still reads the actual OS process/profile lifetime rather than a boolean.
    internal bool Current => core != null && LocalLive(core);
    // The network socket may belong to Chromium's Utility child, rather than
    // the browser PID. This consumes an OS peer observation; PID equality alone
    // cannot admit a destination, a request or a product root.
    internal async Task<bool> OwnsNetworkPeerAsync(int pid,long ticks)
    {
        try {
            if(core==null||!await ReadAsync(core)||browser==null||pid<=0||ticks<browserTicks)return false;
            bool PeerLive()
            {
                if(Ticks(pid)!=ticks||!EnvironmentInstance.GetProcessInfos().Any(p=>p.ProcessId==pid&&
                    p.Kind is CoreWebView2ProcessKind.Browser or CoreWebView2ProcessKind.Utility))return false;
                if(pid==browser.Id)return ticks==browserTicks;
                // Only actual members of this native environment and its current
                // browser tree qualify; siblings/foreign/inherited processes do not.
                return Parent(pid)==browser.Id&&Ticks(browser.Id)==browserTicks;
            }
            return PeerLive()&&await ReadAsync(core)&&PeerLive();
        } catch { return false; }
    }
    bool LocalLive(CoreWebView2 candidate) => !revoked && ReferenceEquals(core, candidate) && target != null &&
        ProfileLive() && browser != null && !browser.HasExited && Ticks(browser.Id) == browserTicks &&
        Parent(browser.Id) == host && Ticks(host) == hostTicks && candidate.BrowserProcessId == browser.Id &&
        SamePath(candidate.Environment.UserDataFolder, profile.Path) &&
        EnvironmentInstance.GetProcessInfos().Any(p => p.ProcessId == browser.Id && p.Kind == CoreWebView2ProcessKind.Browser);
    bool ProfileLive() => !revoked && profile.Live && !directory.IsClosed && !directory.IsInvalid && PlainPath(profile.Path) && DirectoryMatches() &&
        (EnvironmentInstance == null || SamePath(EnvironmentInstance.UserDataFolder, profile.Path));
    bool DirectoryMatches()
    {
        var path = new System.Text.StringBuilder(32768);
        var length = GetFinalPathNameByHandle(directory, path, (uint)path.Capacity, 0);
        return length is > 0 and < 32768 && SamePath(path.ToString().Replace("\\\\?\\", ""), profile.Path);
    }
    static string? Target(JsonElement root)
    {
        if (!root.TryGetProperty("targetInfo", out var info) || info.GetProperty("type").GetString() != "page" ||
            info.TryGetProperty("openerId", out _) || !info.TryGetProperty("targetId", out var id)) return null;
        var text = id.GetString(); return text is { Length: > 0 and <= 256 } && !text.Any(char.IsControl) ? text : null;
    }
    static bool SamePath(string left, string right) => Path.GetFullPath(left).TrimEnd(Path.DirectorySeparatorChar)
        .Equals(Path.GetFullPath(right).TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase);
    static bool PlainPath(string path)
    {
        for (var item = new DirectoryInfo(path); item != null; item = item.Parent)
            if (!item.Exists || (item.Attributes & FileAttributes.ReparsePoint) != 0) return false;
        return true;
    }
    static long Ticks(int pid) { using var p = Process.GetProcessById(pid); return p.StartTime.ToUniversalTime().Ticks; }
    static int Parent(int pid)
    {
        using var p = Process.GetProcessById(pid);
        var info = new ProcessBasic();
        if (NtQueryInformationProcess(p.Handle, 0, ref info, Marshal.SizeOf<ProcessBasic>(), out _) != 0) throw Refused();
        return checked((int)info.Parent.ToInt64());
    }
    bool Revoke() { revoked = true; return false; }
    void OnExit(object? sender, CoreWebView2BrowserProcessExitedEventArgs args) => Revoke();
    static InvalidOperationException Refused() => new("UNVERIFIED_RW_S2_BROWSER_TARGET_OWNERSHIP");
    public void Dispose()
    {
        revoked = true;
        if (EnvironmentInstance != null) EnvironmentInstance.BrowserProcessExited -= OnExit;
        browser?.Dispose(); directory.Dispose();
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessBasic { internal IntPtr Reserved, Peb, Reserved2, Reserved3, Pid, Parent; }
    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, ref ProcessBasic info, int length, out int returned);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, System.Text.StringBuilder path, uint length, uint flags);
}
