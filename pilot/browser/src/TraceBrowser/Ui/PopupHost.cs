using System.Runtime.InteropServices;
using System.Windows;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Ui;

/// <summary>
/// Handles WebView2 new-window requests for every TRACE Browser WebView2.
///
/// V10 section 14: a bank SSO popup opens as a second TRACE Browser window on the
/// SAME WebView2 environment and profile, so the identity provider sees one
/// continuous session. Chrome is never launched and no identity provider policy is
/// bypassed. Closing the popup returns to the parent normally.
///
/// This lives in one place rather than in each window so the behaviour the
/// self-test exercises is the behaviour that ships.
/// </summary>
internal static class PopupHost
{
    public static void Attach(CoreWebView2 core, CoreWebView2Environment environment, Window? owner)
    {
        core.NewWindowRequested += async (_, args) =>
        {
            var deferral = args.GetDeferral();
            try
            {
                var popup = new PopupWindow(environment);
                if (owner is not null && !ReferenceEquals(owner, popup)) popup.Owner = owner;
                popup.Show();

                var created = await popup.EnsureAsync();
                if (created is null)
                {
                    // Could not create a TRACE-owned window; refuse rather than let
                    // the request escape to another browser.
                    args.Handled = true;
                    popup.Close();
                    return;
                }

                args.NewWindow = created;
                args.Handled = true;
                Opened?.Invoke(popup);
            }
            catch (Exception error) when (error is COMException or InvalidOperationException)
            {
                args.Handled = true;
            }
            finally
            {
                deferral.Complete();
            }
        };
    }

    /// <summary>Raised after a popup window has been created. Used by the self-test.</summary>
    public static event Action<PopupWindow>? Opened;
}
