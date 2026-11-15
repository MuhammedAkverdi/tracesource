using System.Windows;
using Trace.Browser.Modes;
using Trace.Browser.Trace;

namespace Trace.Browser;

/// <summary>
/// Entry point for the portable TRACE Browser.
///
/// The executable is self-contained and runs from an extracted directory: it needs
/// no installer, no administrator rights, no .NET runtime on the workstation and
/// no registry or policy change (V10 sections 2, 19 and 26).
/// </summary>
internal static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        if (HasFlag(args, "--probe")) return ProbeMode.Run();
        if (HasFlag(args, "--self-test")) return SelfTestMode.Run();
        if (HasFlag(args, "--test-suite")) return TestSuiteMode.Run(args);
        if (HasFlag(args, "--observe-h1") || HasFlag(args, "--observe")) return ObserveH1Mode.Run(args);
        if (HasFlag(args, "--help") || HasFlag(args, "-h") || HasFlag(args, "/?")) return Usage();

        var unknown = args.FirstOrDefault(argument => argument.StartsWith('-'));
        if (unknown is not null)
        {
            ConsoleHost.WriteLine("TRACE_STOPPED");
            ConsoleHost.WriteLine("UNKNOWN_ARGUMENT");
            return 2;
        }

        return RunBrowser(args.FirstOrDefault());
    }

    private static int RunBrowser(string? startUrl)
    {
        // V10 section 3: detect through the supported API, report and exit cleanly
        // if the runtime is absent. Never download it, never fall back elsewhere.
        if (WebView2Runtime.DetectVersion() is null)
        {
            ConsoleHost.WriteLine("TRACE_STOPPED");
            ConsoleHost.WriteLine("WEBVIEW2_RUNTIME_NOT_AVAILABLE");

            MessageBox.Show(
                "TRACE_STOPPED\nWEBVIEW2_RUNTIME_NOT_AVAILABLE\n\n" +
                "Microsoft Edge WebView2 Runtime bu bilgisayarda bulunamadı.\n" +
                "TRACE Browser calisamaz. Kurulum için BT onayi gerekir.",
                "TRACE Browser",
                MessageBoxButton.OK,
                MessageBoxImage.Warning);

            return 3;
        }

        var application = new App();
        application.InitializeComponent();

        using var profile = SessionProfile.CreateEphemeral();
        using var sourceSession = new RuntimeWitnessMvcSourceSession();
        var window = new Ui.MainWindow(profile, sourceSession);

        if (startUrl is not null)
        {
            var check = UrlCheckOrNull(startUrl);
            if (check is not null) window.InitialUrl = check;
        }

        return application.Run(window);
    }

    private static string? UrlCheckOrNull(string candidate)
    {
        var check = UrlPolicy.Check(candidate);
        return check.IsAllowed ? check.Url : null;
    }

    private static int Usage()
    {
        ConsoleHost.WriteLine("TRACE_BROWSER");
        ConsoleHost.WriteLine("  (no argument)   start the portable TRACE Browser");
        ConsoleHost.WriteLine("  <http url>      start and open one http/https address");
        ConsoleHost.WriteLine("  --probe         report WebView2 runtime capability only");
        ConsoleHost.WriteLine("  --self-test     run the WebView2 acceptance test on loopback content");
        ConsoleHost.WriteLine("  --test-suite    run the offline browser test suite");
        return 0;
    }

    private static bool HasFlag(string[] args, string flag) =>
        args.Any(argument => string.Equals(argument, flag, StringComparison.OrdinalIgnoreCase));
}
