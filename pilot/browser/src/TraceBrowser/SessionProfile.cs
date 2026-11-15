namespace Trace.Browser;

/// <summary>
/// The WebView2 user-data folder for one run (V10 section 15).
///
/// It lives under %LOCALAPPDATA%\TRACE\browser\&lt;session-id&gt;, never inside the
/// customer repository, and is removed on a normal exit. Windows can still hold a
/// transient cache file at shutdown, so removal is best effort by design: failing
/// the product over one locked file would be worse than leaving it.
///
/// Cookies and cache contents are never read or logged by TRACE.
/// </summary>
internal sealed class SessionProfile : IDisposable
{
    private bool _disposed, _witnessClaimed;
    private readonly object _lifetime = new();
    private SessionProfile(string path) => Path = path;

    public string Path { get; }
    internal bool Live { get { lock (_lifetime) return !_disposed; } }
    internal bool ClaimWitnessLaunch()
    {
        lock (_lifetime) {
            if (_disposed || _witnessClaimed) return false;
            _witnessClaimed = true;
            return true;
        }
    }

    public static SessionProfile CreateEphemeral()
    {
        var root = System.IO.Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "TRACE", "browser");

        var sessionId = DateTime.UtcNow.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N")[..8];
        var path = System.IO.Path.Combine(root, sessionId);
        Directory.CreateDirectory(path);
        return new SessionProfile(path);
    }

    public void Dispose()
    {
        lock (_lifetime) _disposed = true;
        try
        {
            if (Directory.Exists(Path)) Directory.Delete(Path, recursive: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // A file WebView2 has not released yet. Not a product failure.
        }
    }
}
