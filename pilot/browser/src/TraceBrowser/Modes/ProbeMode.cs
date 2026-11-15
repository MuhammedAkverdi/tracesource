using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Modes;

/// <summary>
/// `TRACE_BROWSER.exe --probe` (V10 section 21).
///
/// Reports only whether this workstation can host the portable browser. It makes
/// no network call, downloads nothing, installs nothing and reads no repository or
/// customer data, so an operator can run it on a locked-down bank PC and hand the
/// four lines to IT.
/// </summary>
internal static class ProbeMode
{
    public static int Run()
    {
        ConsoleHost.WriteLine("TRACE_BROWSER_PROBE");

        var version = WebView2Runtime.DetectVersion();
        var available = version is not null;

        ConsoleHost.WriteLine("WEBVIEW2_RUNTIME=" + (available ? "AVAILABLE" : "UNAVAILABLE"));
        ConsoleHost.WriteLine("WEBVIEW2_VERSION=" + (version ?? "unavailable"));
        ConsoleHost.WriteLine("ARCH=" + WebView2Runtime.Architecture);

        return available ? 0 : 3;
    }
}

/// <summary>
/// Runtime detection through the supported WebView2 API only.
///
/// V10 section 3: an absent runtime is reported and the process exits cleanly. It
/// is never downloaded, no installer is run, elevation is never requested, and
/// there is no silent fall back to another browser.
/// </summary>
internal static class WebView2Runtime
{
    public static string Architecture => RuntimeArchitecture();

    public static string? DetectVersion()
    {
        try
        {
            var version = CoreWebView2Environment.GetAvailableBrowserVersionString();
            return string.IsNullOrWhiteSpace(version) ? null : version;
        }
        catch (WebView2RuntimeNotFoundException)
        {
            return null;
        }
        catch (DllNotFoundException)
        {
            // The native loader itself is missing from the package directory.
            return null;
        }
        catch (Exception error) when (error is BadImageFormatException or EntryPointNotFoundException)
        {
            return null;
        }
    }

    private static string RuntimeArchitecture() =>
        System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture switch
        {
            System.Runtime.InteropServices.Architecture.X64 => "x64",
            System.Runtime.InteropServices.Architecture.X86 => "x86",
            System.Runtime.InteropServices.Architecture.Arm64 => "arm64",
            var other => other.ToString().ToLowerInvariant()
        };
}
