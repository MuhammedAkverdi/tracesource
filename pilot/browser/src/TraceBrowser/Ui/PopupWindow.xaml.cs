using System.Runtime.InteropServices;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Trace;

namespace Trace.Browser.Ui;

/// <summary>
/// A second TRACE Browser window for an SSO or bank-initiated popup (V10 section 14).
///
/// It is created on the SAME WebView2 environment and profile as the main window,
/// so the identity provider sees one continuous session. Chrome is never launched,
/// and no identity provider policy is bypassed. Closing it returns to the parent.
/// </summary>
public partial class PopupWindow : Window
{
    private readonly CoreWebView2Environment _environment;

    internal PopupWindow(CoreWebView2Environment environment)
    {
        _environment = environment;
        InitializeComponent();
        Closed += (_, _) => Web.Dispose();
    }

    /// <summary>True when the popup's WebView2 still has DevTools disabled.</summary>
    internal bool IsWebViewDevToolsEnabled => Web.CoreWebView2?.Settings.AreDevToolsEnabled ?? false;

    /// <summary>
    /// True when this popup shares the parent's WebView2 profile, which is what
    /// keeps an SSO session continuous (V10 section 14).
    ///
    /// Compared by user-data folder and browser version rather than by reference:
    /// CoreWebView2.Environment hands back a fresh interop wrapper on each access,
    /// so reference identity would say nothing about the underlying profile.
    /// </summary>
    internal bool UsesEnvironment(CoreWebView2Environment environment)
    {
        var actual = Web.CoreWebView2?.Environment;
        if (actual is null) return false;

        return string.Equals(actual.UserDataFolder, environment.UserDataFolder, StringComparison.OrdinalIgnoreCase)
            && actual.BrowserVersionString == environment.BrowserVersionString;
    }

    /// <summary>
    /// Initialises the popup's WebView2 and returns its core, which the caller
    /// hands back to WebView2 as the new window.
    /// </summary>
    internal async Task<CoreWebView2?> EnsureAsync()
    {
        try
        {
            await Web.EnsureCoreWebView2Async(_environment);
        }
        catch (Exception error) when (error is WebView2RuntimeNotFoundException or COMException)
        {
            return null;
        }

        var core = Web.CoreWebView2;
        BrowserPolicy.Apply(core);
        if (!await EventRegistrationController.InstallAsync(core)) return null;

        core.SourceChanged += (_, _) => AddressLabel.Text = core.Source;
        core.DocumentTitleChanged += (_, _) => Title = string.IsNullOrEmpty(core.DocumentTitle)
            ? "TRACE Browser"
            : core.DocumentTitle;

        core.DownloadStarting += (_, args) =>
        {
            args.Cancel = true;
            args.Handled = true;
        };

        // A popup that opens a further popup stays inside TRACE Browser too.
        PopupHost.Attach(core, _environment, this);

        core.WindowCloseRequested += (_, _) => Close();

        AddressLabel.Text = core.Source;
        return core;
    }

}
