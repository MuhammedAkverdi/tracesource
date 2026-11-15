using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Trace.Browser;
using Trace.Browser.Trace;

internal static class Program
{
    static int pass, fail;
    static void Check(bool value, string code) { if (value) pass++; else { fail++; Console.WriteLine("FAIL=" + code); } }
    [STAThread] static int Main()
    {
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var view = new WebView2();
        var window = new Window { Content = view, Width = 20, Height = 20, ShowInTaskbar = false,
            WindowStyle = WindowStyle.None, Left = -32000, Top = -32000 };
        window.Loaded += async (_, _) => {
            try { await Run(view); }
            catch { fail++; Console.WriteLine("FAIL=OWNERSHIP_FOCUS_EXCEPTION"); }
            finally { view.Dispose(); window.Close(); app.Shutdown(); }
        };
        app.Run(window);
        Console.WriteLine($"OWNERSHIP_PASS={pass};FAIL={fail};WRONG_CONFIRMED=0;PRODUCT_CLAIMS=0");
        return fail == 0 ? 0 : 1;
    }
    static async Task Run(WebView2 view)
    {
        using var profile = SessionProfile.CreateEphemeral();
        using var lease = await RuntimeWitnessOwnedBrowserTarget.CreateAsync(profile);
        await view.EnsureCoreWebView2Async(lease.EnvironmentInstance);
        Check(await lease.BindAsync(view.CoreWebView2), "ACTUAL_HOST_CHILD_AND_TARGET");
        Check(await lease.ReadAsync(view.CoreWebView2), "FRESH_TARGET_PROCESS_PROFILE_READ");
        Check(await lease.ReadAsync(view.CoreWebView2), "SECOND_NATIVE_TARGET_READ");
        Check(!await lease.BindAsync(view.CoreWebView2), "TARGET_REBIND_REFUSED");
        bool duplicate = false;
        try { using var other = await RuntimeWitnessOwnedBrowserTarget.CreateAsync(profile); }
        catch (InvalidOperationException) { duplicate = true; }
        Check(duplicate, "PROFILE_LAUNCH_REUSE_REFUSED");
        using var foreignProfile = SessionProfile.CreateEphemeral();
        using var foreign = await RuntimeWitnessOwnedBrowserTarget.CreateAsync(foreignProfile);
        Check(!await foreign.BindAsync(view.CoreWebView2), "FOREIGN_PROFILE_TARGET_REFUSED");
        Check(!await foreign.ReadAsync(view.CoreWebView2), "FOREIGN_TARGET_STICKY_REFUSAL");
        Check(await lease.ReadAsync(view.CoreWebView2), "INDEPENDENT_OWNED_TARGET_PRESERVED");
        var listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);
        listener.Start();
        try {
            view.CoreWebView2.Navigate("http://127.0.0.1:"+((System.Net.IPEndPoint)listener.LocalEndpoint).Port+"/");
            using var accepted=await listener.AcceptSocketAsync().WaitAsync(TimeSpan.FromSeconds(10));
            var peer=Trace.ReceivingRequestSpike.TcpProcessOwnership.Read(accepted);
            Check(peer!=null&&await lease.OwnsNetworkPeerAsync(peer.Value.ClientPid,peer.Value.ClientTicks),"ACTUAL_BROWSER_SOCKET_OWNER_IN_SAME_NATIVE_ENVIRONMENT");
            Check(peer!=null&&!await lease.OwnsNetworkPeerAsync(peer.Value.ClientPid,peer.Value.ClientTicks+1),"STALE_NETWORK_PROCESS_START_REFUSED");
            Check(!await lease.OwnsNetworkPeerAsync(Environment.ProcessId,System.Diagnostics.Process.GetCurrentProcess().StartTime.ToUniversalTime().Ticks),"FOREIGN_HOST_SOCKET_PEER_REFUSED");
            // Release the synthetic browser request; never read or persist its data.
            await accepted.SendAsync(System.Text.Encoding.ASCII.GetBytes("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"));
            Check(await lease.ReadAsync(view.CoreWebView2),"INDEPENDENT_BROWSER_PRESERVED_AFTER_PEER_REJECTIONS");
        } finally {listener.Stop();}
        if (await lease.ReadAsync(view.CoreWebView2)) {
            using var browser = System.Diagnostics.Process.GetProcessById(checked((int)view.CoreWebView2.BrowserProcessId));
            browser.Kill(true); await browser.WaitForExitAsync();
            Check(!await lease.ReadAsync(view.CoreWebView2), "ACTUAL_BROWSER_EXIT_REVOKES_TARGET");
        } else Check(false, "BROWSER_NOT_OWNED_FOR_EXIT_TEST");
        lease.Dispose();
        Check(!await lease.ReadAsync(view.CoreWebView2), "CLOSED_TARGET_REFUSED");
        using var disposed = SessionProfile.CreateEphemeral(); disposed.Dispose();
        bool closed = false;
        try { using var other = await RuntimeWitnessOwnedBrowserTarget.CreateAsync(disposed); }
        catch (InvalidOperationException) { closed = true; }
        Check(closed, "DISPOSED_PROFILE_REFUSED");
        using var populated = SessionProfile.CreateEphemeral();
        File.WriteAllText(Path.Combine(populated.Path, "synthetic-marker"), "fixture");
        bool inherited = false;
        try { using var other = await RuntimeWitnessOwnedBrowserTarget.CreateAsync(populated); }
        catch (InvalidOperationException) { inherited = true; }
        Check(inherited, "PREEXISTING_PROFILE_REFUSED");
    }
}
