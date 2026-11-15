using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Ui;

/// <summary>
/// The settings every TRACE Browser WebView2 gets, main window and popup alike.
///
/// V10 section 12: bank content keeps normal Windows and network security. TLS and
/// certificate errors are left to WebView2's own handling, the sandbox is untouched,
/// the user agent is not spoofed, same-origin policy stays on, and no host object
/// is exposed to the page. Nothing here weakens the browser to make TRACE work.
/// </summary>
internal static class BrowserPolicy
{
    public static void Apply(CoreWebView2 core)
    {
        var settings = core.Settings;

        // V10 section 17: no DevTools in the portable browser. The operator works
        // through the TRACE panel only.
        settings.AreDevToolsEnabled = false;
        settings.AreBrowserAcceleratorKeysEnabled = false;

        // The NEXT INTERACTION listener reports through WebView2's own messaging.
        // No host object is injected (V10 section 12).
        settings.IsWebMessageEnabled = true;
        settings.AreHostObjectsAllowed = false;

        // A bank session should not leave credentials or form data in the profile.
        settings.IsGeneralAutofillEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;

        settings.IsScriptEnabled = true;
        settings.IsStatusBarEnabled = true;
        settings.AreDefaultScriptDialogsEnabled = true;
        settings.IsBuiltInErrorPageEnabled = true;

        GuardNavigation(core);
    }

    /// <summary>
    /// V10 section 13, applied to every navigation rather than only to typed ones:
    /// a page cannot reach file, javascript, data, chrome or edge by starting the
    /// navigation itself. Attached by <see cref="Apply"/> so no window can miss it.
    /// </summary>
    public static void GuardNavigation(CoreWebView2 core)
    {
        core.NavigationStarting += (_, args) =>
        {
            if (!Trace.UrlPolicy.IsNavigationAllowed(args.Uri)) args.Cancel = true;
        };
    }
}
