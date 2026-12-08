// Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

internal static class Program
{
    static int Main(string[] args)
    {
        try
        {
            if (args.Length != 5 || (args[0] != "verify" && args[0] != "launch")) throw new Exception("INVALID_ARGUMENTS");
            string file = Path.GetFullPath(args[1]);
            if (!Path.IsPathFullyQualified(args[1]) || file.StartsWith(@"\\") || Path.GetExtension(file) != ".exe") throw new Exception("UNSAFE_PATH");
            for (string? p = file; p != null; p = Path.GetDirectoryName(p))
                if ((File.GetAttributes(p) & FileAttributes.ReparsePoint) != 0) throw new Exception("REPARSE_POINT");
            if (!long.TryParse(args[3], NumberStyles.None, CultureInfo.InvariantCulture, out long length) || length < 1024 || length > 1073741824) throw new Exception("INVALID_LENGTH");
            // Deny modification and replacement until the installer has exited.
            using var locked = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (locked.Length != length) throw new Exception("LENGTH_MISMATCH");
            string hash = Convert.ToHexString(SHA256.HashData(locked)).ToLowerInvariant();
            if (!CryptographicOperations.FixedTimeEquals(System.Text.Encoding.ASCII.GetBytes(hash), System.Text.Encoding.ASCII.GetBytes(args[2]))) throw new Exception("HASH_MISMATCH");
            VerifyPublisher(file, locked.SafeFileHandle.DangerousGetHandle());
            var version = FileVersionInfo.GetVersionInfo(file);
            if (version.ProductName != TrustedPublishers.Product || version.ProductVersion != args[4]) throw new Exception("PRODUCT_OR_VERSION_MISMATCH");
            if (args[0] == "verify") { Console.WriteLine("PHASE_SIGNATURE_VERIFIED"); return 0; }
            // Assisted installer, no silent switch, no elevation script or shell command.
            using var installer = Process.Start(new ProcessStartInfo(file) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(file)! });
            if (installer == null) throw new Exception("INSTALLER_START_FAILED");
            Console.WriteLine("PHASE_INSTALLER_STARTED"); Console.Out.Flush();
            installer.WaitForExit();
            return installer.ExitCode;
        }
        catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; }
    }

    static void VerifyPublisher(string file, IntPtr handle)
    {
        var action = new Guid("00AAC56B-CD44-11D0-8CC2-00C04FC295EE");
        var info = new FileInfoNative { Size = (uint)Marshal.SizeOf<FileInfoNative>(), Path = file, Handle = handle };
        IntPtr memory = Marshal.AllocHGlobal(Marshal.SizeOf<FileInfoNative>());
        Marshal.StructureToPtr(info, memory, false);
        var trust = new TrustData { Size = (uint)Marshal.SizeOf<TrustData>(), UiChoice = 2, Revocation = 1, UnionChoice = 1, FileInfo = memory, StateAction = 1, ProviderFlags = 0x80 };
        try
        {
            int result = WinVerifyTrust(new IntPtr(-1), ref action, ref trust);
            if (result != 0) throw new Exception("AUTHENTICODE_REJECTED_" + result.ToString("X8"));
            IntPtr provider = WTHelperProvDataFromStateData(trust.StateData);
            IntPtr signerPointer = WTHelperGetProvSignerFromChain(provider, 0, false, 0);
            if (signerPointer == IntPtr.Zero) throw new Exception("SIGNER_MISSING");
            var signer = Marshal.PtrToStructure<ProviderSigner>(signerPointer);
            if (signer.CertCount < 1 || signer.CertChain == IntPtr.Zero) throw new Exception("CERTIFICATE_MISSING");
            // Read the signer certificate from the chain actually verified by WinVerifyTrust.
            IntPtr certContext = Marshal.ReadIntPtr(signer.CertChain, IntPtr.Size == 8 ? 8 : 4);
            using var cert = new X509Certificate2(certContext);
            string pin = cert.GetCertHashString(HashAlgorithmName.SHA256).ToLowerInvariant();
            if (!TrustedPublishers.Sha256.Contains(pin, StringComparer.Ordinal)) throw new Exception("UNTRUSTED_PUBLISHER");
        }
        finally
        {
            trust.StateAction = 2; WinVerifyTrust(new IntPtr(-1), ref action, ref trust);
            Marshal.DestroyStructure<FileInfoNative>(memory); Marshal.FreeHGlobal(memory);
        }
    }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct FileInfoNative { public uint Size; [MarshalAs(UnmanagedType.LPWStr)] public string Path; public IntPtr Handle; public IntPtr KnownSubject; }
    [StructLayout(LayoutKind.Sequential)]
    struct TrustData { public uint Size; public IntPtr Policy, Sip; public uint UiChoice, Revocation, UnionChoice; public IntPtr FileInfo; public uint StateAction; public IntPtr StateData, Url; public uint ProviderFlags, UiContext; public IntPtr SignatureSettings; }
    [StructLayout(LayoutKind.Sequential)]
    struct ProviderSigner { public uint Size; public System.Runtime.InteropServices.ComTypes.FILETIME VerifyTime; public uint CertCount; public IntPtr CertChain; }
    [DllImport("wintrust.dll", ExactSpelling=true)] static extern int WinVerifyTrust(IntPtr window, ref Guid action, ref TrustData data);
    [DllImport("wintrust.dll", ExactSpelling=true)] static extern IntPtr WTHelperProvDataFromStateData(IntPtr state);
    [DllImport("wintrust.dll", ExactSpelling=true)] static extern IntPtr WTHelperGetProvSignerFromChain(IntPtr data, uint signer, [MarshalAs(UnmanagedType.Bool)] bool counterSigner, uint counterSignerIndex);
}
