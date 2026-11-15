using System.Runtime.InteropServices;
using System.Text;

namespace Trace.Browser;

/// <summary>
/// TRACE_BROWSER is a Windows application, so --probe and --self-test have no
/// console of their own. This attaches to the console that launched the process
/// when there is one, and otherwise writes to whatever the caller redirected
/// stdout to. Nothing here changes system or policy state.
/// </summary>
internal static class ConsoleHost
{
    private const int AttachParentProcess = -1;
    private const int StdOutputHandle = -11;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AttachConsole(int processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern nint GetStdHandle(int handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint GetFileType(nint handle);

    private static bool _ready;

    public static void Attach()
    {
        if (_ready) return;
        _ready = true;

        // A redirected stdout is already a usable handle; only an unredirected
        // launch needs the parent console.
        if (GetFileType(GetStdHandle(StdOutputHandle)) == 0)
        {
            AttachConsole(AttachParentProcess);
        }

        try
        {
            var stdout = Console.OpenStandardOutput();
            var writer = new StreamWriter(stdout, new UTF8Encoding(false)) { AutoFlush = true };
            Console.SetOut(writer);
        }
        catch (IOException)
        {
            // No writable stdout. The exit code still carries the result.
        }
    }

    public static void WriteLine(string line)
    {
        Attach();
        Console.Out.WriteLine(line);
    }
}
