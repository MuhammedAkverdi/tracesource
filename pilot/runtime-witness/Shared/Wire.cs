using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Trace.RuntimeWitness
{
    internal static class Wire
    {
        internal static string Hex(byte[] bytes) => BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
        internal static byte[] Unhex(string text)
        {
            if (text.Length != 64) throw new InvalidDataException();
            var bytes = new byte[32];
            for (int i = 0; i < bytes.Length; i++) bytes[i] = Convert.ToByte(text.Substring(i * 2, 2), 16);
            return bytes;
        }
        internal static string Sha256(string path)
        { using var f = File.OpenRead(path); using var hash = SHA256.Create(); return Hex(hash.ComputeHash(f)); }
        internal static string Mac(byte[] token, string transcript)
        { using var hmac = new HMACSHA256(token); return Hex(hmac.ComputeHash(Encoding.UTF8.GetBytes(transcript))); }
        internal static bool EqualMac(byte[] token, string transcript, string received)
        {
            try { return CryptographicOperations.FixedTimeEquals(Unhex(Mac(token, transcript)), Unhex(received)); }
            catch { return false; }
        }
        internal static byte[] Random32() { var bytes = new byte[32]; using var rng = RandomNumberGenerator.Create(); rng.GetBytes(bytes); return bytes; }
        internal static byte[] Read(Stream stream, int limit = 4096)
        {
            var size = new byte[4]; Exact(stream, size);
            int n = BitConverter.ToInt32(size, 0); if (n <= 0 || n > limit) throw new InvalidDataException();
            var bytes = new byte[n]; Exact(stream, bytes); return bytes;
        }
        private static void Exact(Stream stream, byte[] bytes)
        { int pos = 0; while (pos < bytes.Length) { int n = stream.Read(bytes, pos, bytes.Length - pos); if (n <= 0) throw new EndOfStreamException(); pos += n; } }
        internal static void Write(Stream stream, byte[] bytes)
        { if (bytes.Length == 0 || bytes.Length > 4096) throw new InvalidDataException(); stream.Write(BitConverter.GetBytes(bytes.Length), 0, 4); stream.Write(bytes, 0, bytes.Length); stream.Flush(); }
        internal static byte[] Json(object value) => JsonSerializer.SerializeToUtf8Bytes(value);
        internal static JsonDocument Parse(byte[] bytes)
        {
            // Unknown fields are checked by the per-message caller; duplicates are never accepted.
            var doc = JsonDocument.Parse(bytes, new JsonDocumentOptions { MaxDepth = 4 });
            try { Unique(doc.RootElement); return doc; } catch { doc.Dispose(); throw; }
        }
        private static void Unique(JsonElement e)
        {
            if (e.ValueKind == JsonValueKind.Object) {
                var keys = new System.Collections.Generic.HashSet<string>(StringComparer.Ordinal);
                foreach (var p in e.EnumerateObject()) { if (!keys.Add(p.Name)) throw new InvalidDataException(); Unique(p.Value); }
            } else if (e.ValueKind == JsonValueKind.Array) foreach (var child in e.EnumerateArray()) Unique(child);
        }
        internal static void Keys(JsonElement e, params string[] allowed)
        { foreach (var p in e.EnumerateObject()) if (Array.IndexOf(allowed, p.Name) < 0) throw new InvalidDataException(); }
        internal static string Text(JsonElement e, string key) => e.GetProperty(key).GetString() ?? throw new InvalidDataException();
    }
}
