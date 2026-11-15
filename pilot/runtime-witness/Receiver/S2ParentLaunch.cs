using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Trace.RuntimeWitness;

// Actual Receiver producer of the existing 273-byte parent launch transcript.
// OBSERVED launch prerequisite only: never a source/runtime capability.
internal sealed class S2ParentLaunch : IDisposable
{
    readonly object sync = new object();
    readonly List<FileStream> pins = new List<FileStream>();
    readonly string[] paths, hashes;
    readonly NamedPipeServerStream channel;
    readonly long parentTicks = WindowsPeer.Ticks(Environment.ProcessId);
    readonly CancellationTokenSource deadline = new CancellationTokenSource(10000);
    Process? child;
    long childTicks;
    bool closed, released;
    internal readonly string Endpoint = "trace-rw-s2-parent-" + Guid.NewGuid().ToString("N");
    internal string Host => paths[0];

    internal S2ParentLaunch(string image)
    {
        paths = new[] { Environment.ProcessPath ?? throw new InvalidDataException(), image,
            Path.ChangeExtension(image, ".runtimeconfig.json"), Path.ChangeExtension(image, ".deps.json") };
        hashes = new string[4];
        channel = WindowsPeer.Create(Endpoint);
        try {
            if (!Path.GetFileName(paths[0]).Equals("dotnet.exe", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
            for (int i = 0; i < paths.Length; i++) {
                string path = paths[i];
                if (!Path.IsPathFullyQualified(path) || path.StartsWith("\\\\", StringComparison.Ordinal)) throw new InvalidDataException();
                path = Path.GetFullPath(path);
                string suffix = path.Substring(Path.GetPathRoot(path)!.Length);
                if (suffix.Contains(':') || suffix.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                    .Any(p => p.EndsWith('.') || p.EndsWith(' '))) throw new InvalidDataException();
                for (string? part = path; part != null; part = Path.GetDirectoryName(part))
                    if ((File.GetAttributes(part) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
                paths[i] = path;
                var pin = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); pins.Add(pin);
                if (pin.Length > 64 * 1024 * 1024) throw new InvalidDataException();
                hashes[i] = Convert.ToHexString(SHA256.HashData(pin)).ToLowerInvariant();
            }
            if (File.Exists(Path.ChangeExtension(image, ".runtimeconfig.dev.json"))) throw new InvalidDataException();
        } catch { Dispose(); throw; }
    }

    // Process is supplied only by Receiver's own Process.Start; no PID/JSON ingress.
    internal void Attach(Process process)
    {
        lock (sync) {
            if (closed || child != null || WindowsPeer.Parent(process.Id) != Environment.ProcessId) throw new InvalidDataException();
            child = process; childTicks = process.StartTime.ToUniversalTime().Ticks;
            process.Exited += (_, _) => Dispose(); process.EnableRaisingEvents = true;
            if (process.HasExited) { Dispose(); throw new InvalidDataException(); }
        }
        _ = BindAsync();
    }
    async Task BindAsync()
    {
        try {
            await channel.WaitForConnectionAsync(deadline.Token);
            byte[] transcript = new byte[273]; transcript[0] = 1;
            lock (sync) {
                if (closed || child == null || child.HasExited || WindowsPeer.Client(channel) != child.Id ||
                    WindowsPeer.Parent(child.Id) != Environment.ProcessId || WindowsPeer.Ticks(child.Id) != childTicks ||
                    WindowsPeer.Ticks(Environment.ProcessId) != parentTicks) throw new InvalidDataException();
                BinaryPrimitives.WriteInt64LittleEndian(transcript.AsSpan(1, 8), parentTicks);
                BinaryPrimitives.WriteInt64LittleEndian(transcript.AsSpan(9, 8), childTicks);
                for (int i = 0; i < 4; i++) {
                    SHA256.HashData(Encoding.UTF8.GetBytes(paths[i].ToUpperInvariant())).CopyTo(transcript, 17 + i * 64);
                    Convert.FromHexString(hashes[i]).CopyTo(transcript, 49 + i * 64);
                }
            }
            await channel.WriteAsync(transcript, deadline.Token);
            await channel.FlushAsync(deadline.Token);
            // Keep the channel and pins until epoch close/process exit. No values,
            // paths, args, environment or payload digests are exported.
        } catch { Dispose(); }
    }
    public void Dispose()
    {
        lock (sync) {
            if (!closed) { closed = true; deadline.Cancel(); channel.Dispose(); }
            // Epoch EOF revokes the channel even when the caller retains its
            // child. Retain file pins until that actual process has exited.
            if (!released && (child == null || child.HasExited)) {
                released = true; foreach (var pin in pins) pin.Dispose(); pins.Clear();
                deadline.Dispose();
            }
        }
    }
}
