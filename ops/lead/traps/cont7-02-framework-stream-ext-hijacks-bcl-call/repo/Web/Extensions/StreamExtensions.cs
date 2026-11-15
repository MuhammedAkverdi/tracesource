using System.IO;

namespace Web.Extensions;

public static class StreamExtensions
{
    public static string Trim(this Stream s)
    {
        return "stream_trimmed";
    }
}
