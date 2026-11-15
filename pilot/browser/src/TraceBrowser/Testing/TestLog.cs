using System.Text;

namespace Trace.Browser.Testing;

/// <summary>
/// Collects every line a test mode prints and every value it observed, so the
/// privacy assertions can be made over the complete output rather than over a
/// hand-picked field (V10 section 23).
/// </summary>
internal sealed class TestLog
{
    private readonly StringBuilder _all = new();

    public int Passed { get; private set; }
    public int Failed { get; private set; }

    /// <summary>Everything this run emitted, for the "no secret left the page" check.</summary>
    public string Everything => _all.ToString();

    public void Check(bool condition, string name, string? detail = null)
    {
        if (condition)
        {
            Passed++;
            Write($"  PASS  {name}");
        }
        else
        {
            Failed++;
            Write($"  FAIL  {name}" + (detail is null ? "" : $" :: {detail}"));
        }
    }

    public void Section(string name) => Write(name);

    public void Write(string line)
    {
        _all.AppendLine(line);
        ConsoleHost.WriteLine(line);
    }

    /// <summary>Records a value the test observed without printing it, so it still counts as output.</summary>
    public void Observe(string label, string? value) => _all.AppendLine($"[observed] {label}={value}");
}
