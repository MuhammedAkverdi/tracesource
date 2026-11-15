using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Trace.RuntimeWitness
{
    internal static class WindowsPeer
    {
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint pid);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint pid);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string sddl, uint revision, out IntPtr descriptor, out uint size);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern SafePipeHandle CreateNamedPipe(string name, uint access, uint mode, uint max, uint output, uint input, uint timeout, ref SecurityAttributes security);
        [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
        [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll")] static extern IntPtr GetCurrentThread();
        [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenThreadToken(IntPtr thread, uint access, bool asSelf, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr info, int length, out int required);
        [DllImport("advapi32.dll")] static extern bool IsValidSid(IntPtr sid);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr text);
        [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
        [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, ref ProcessBasic info, int length, out int returned);
        [DllImport("kernel32.dll", SetLastError = true)] static extern UIntPtr VirtualQueryEx(IntPtr process, IntPtr address, out MemoryInfo info, UIntPtr length);
        [DllImport("psapi.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern uint GetMappedFileName(IntPtr process, IntPtr address, System.Text.StringBuilder name, uint size);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint QueryDosDevice(string device, System.Text.StringBuilder target, int size);
        [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { internal int Length; internal IntPtr Descriptor; internal int Inherit; }
        [StructLayout(LayoutKind.Sequential)] struct MemoryInfo { internal IntPtr BaseAddress, AllocationBase; internal uint AllocationProtect; internal UIntPtr RegionSize; internal uint State, Protect, Type; }
        [StructLayout(LayoutKind.Sequential)] struct ProcessBasic { internal IntPtr Reserved, Peb, Reserved2, Reserved3, Pid, Parent; }
        internal static int Parent(int pid)
        {
            var handle = OpenProcess(0x400, false, checked((uint)pid)); if (handle == IntPtr.Zero) throw new InvalidDataException();
            try { var info = new ProcessBasic(); if (NtQueryInformationProcess(handle, 0, ref info, Marshal.SizeOf<ProcessBasic>(), out _) != 0) throw new InvalidDataException(); return checked((int)info.Parent.ToInt64()); }
            finally { CloseHandle(handle); }
        }
        internal static int Client(NamedPipeServerStream pipe) => GetNamedPipeClientProcessId(pipe.SafePipeHandle, out var pid) ? checked((int)pid) : throw new InvalidDataException();
        internal static int Server(NamedPipeClientStream pipe) => GetNamedPipeServerProcessId(pipe.SafePipeHandle, out var pid) ? checked((int)pid) : throw new InvalidDataException();
        internal static long Ticks(int pid) { using var process = Process.GetProcessById(pid); return process.StartTime.ToUniversalTime().Ticks; }
        internal static string CurrentUserSid()
        {
            if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows)) throw new PlatformNotSupportedException();
            // Match the effective WindowsIdentity: honor impersonation, and fall back only on ERROR_NO_TOKEN.
            // TOKEN_QUERY=8; TokenUser=1. Query failures never authorize the process identity instead.
            if (!OpenThreadToken(GetCurrentThread(), 8, true, out var token)) {
                if (Marshal.GetLastWin32Error() != 1008 || !OpenProcessToken(GetCurrentProcess(), 8, out token)) throw new InvalidDataException();
            }
            IntPtr info = IntPtr.Zero, text = IntPtr.Zero;
            try {
                if (GetTokenInformation(token, 1, IntPtr.Zero, 0, out var size) || Marshal.GetLastWin32Error() != 122 || size < IntPtr.Size || size > 65536) throw new InvalidDataException();
                info = Marshal.AllocHGlobal(size);
                if (!GetTokenInformation(token, 1, info, size, out var returned) || returned < IntPtr.Size || returned > size) throw new InvalidDataException();
                var sid = Marshal.ReadIntPtr(info);
                if (!IsValidSid(sid) || !ConvertSidToStringSid(sid, out text)) throw new InvalidDataException();
                return Marshal.PtrToStringUni(text) ?? throw new InvalidDataException();
            } finally {
                if (text != IntPtr.Zero) LocalFree(text);
                if (info != IntPtr.Zero) Marshal.FreeHGlobal(info);
                CloseHandle(token);
            }
        }
        internal static NamedPipeServerStream Create(string name)
        {
            if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows)) throw new PlatformNotSupportedException();
            string sid = CurrentUserSid();
            if (!ConvertStringSecurityDescriptorToSecurityDescriptor("D:P(A;;GA;;;" + sid + ")", 1, out var descriptor, out _)) throw new InvalidDataException();
            try {
                var security = new SecurityAttributes { Length = Marshal.SizeOf<SecurityAttributes>(), Descriptor = descriptor };
                // PIPE_REJECT_REMOTE_CLIENTS=8, FILE_FLAG_FIRST_PIPE_INSTANCE=0x80000.
                var handle = CreateNamedPipe("\\\\.\\pipe\\" + name, 3 | 0x80000 | 0x40000000, 8, 1, 4096, 4096, 100, ref security);
                if (handle.IsInvalid) throw new InvalidDataException();
                return new NamedPipeServerStream(PipeDirection.InOut, false, true, handle);
            } finally { LocalFree(descriptor); }
        }
        // The trusted CLR maps the locked, offline-pinned managed PE. OS peer PID/HMAC alone is insufficient.
        // If mapping enumeration is unavailable, admission stays HOOK_UNVERIFIED.
        internal static bool Mapped(int pid, string path)
        {
            if (IntPtr.Size != 8) return false;
            string full = Path.GetFullPath(path);
            string drive = Path.GetPathRoot(full)?.TrimEnd('\\') ?? "";
            var device = new System.Text.StringBuilder(1024);
            if (QueryDosDevice(drive, device, device.Capacity) == 0) return false;
            string expected = device + full.Substring(drive.Length);
            var process = OpenProcess(0x400 | 0x10, false, checked((uint)pid));
            if (process == IntPtr.Zero) return false;
            try {
                ulong address = 0; int size = Marshal.SizeOf<MemoryInfo>();
                while (address < 0x0000800000000000UL && VirtualQueryEx(process, new IntPtr((long)address), out var info, (UIntPtr)size) != UIntPtr.Zero) {
                    if (info.Type == 0x1000000 || info.Type == 0x40000) {
                        var name = new System.Text.StringBuilder(32768);
                        if (GetMappedFileName(process, info.BaseAddress, name, (uint)name.Capacity) > 0 &&
                            string.Equals(name.ToString(), expected, StringComparison.OrdinalIgnoreCase)) return true;
                    }
                    ulong next = checked((ulong)info.BaseAddress.ToInt64() + info.RegionSize.ToUInt64());
                    if (next <= address) return false; address = next;
                }
            } finally { CloseHandle(process); }
            return false;
        }
    }
}
