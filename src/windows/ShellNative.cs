using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace SemantiPath;

internal static class ShellNative
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    internal static extern int SHSetLocalizedName(string path, string module, int id);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    internal static extern int SHRemoveLocalizedName(string path);
    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool PathMakeSystemFolder(string path);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern void SHChangeNotify(uint eventId, uint flags, string? item1, IntPtr item2);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name, ushort language, byte[] data, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool EndUpdateResource(IntPtr update, bool discard);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string name, uint access, uint sharing, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation info);
    [DllImport("shell32.dll")]
    private static extern int SHGetKnownFolderPath(ref Guid id, uint flags, IntPtr token, out IntPtr path);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetLongPathName(string shortPath, StringBuilder longPath, uint size);

    // Shell rewrites LocalizedResourceName with 8.3 names, so compare through the long form.
    internal static string LongPath(string path)
    {
        if (string.IsNullOrEmpty(path)) return path;
        var buffer = new StringBuilder(1024);
        uint length = GetLongPathName(path, buffer, (uint)buffer.Capacity);
        return length == 0 || length >= buffer.Capacity ? path : buffer.ToString(0, (int)length);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        [PreserveSig] int BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        [PreserveSig] int GetParent(out IShellItem parent);
        [PreserveSig] int GetDisplayName(uint kind, out IntPtr name);
        [PreserveSig] int GetAttributes(uint mask, out uint attributes);
        [PreserveSig] int Compare(IShellItem other, uint hint, out int order);
    }

    internal static string DesktopPath()
    {
        Guid id = new("B4BFCC3A-DB2C-424C-B029-7FE99A87C641");
        Marshal.ThrowExceptionForHR(SHGetKnownFolderPath(ref id, 0, IntPtr.Zero, out var value));
        try { return Marshal.PtrToStringUni(value)!; } finally { Marshal.FreeCoTaskMem(value); }
    }

    internal static string FileKey(string path)
    {
        using var file = CreateFile(path, 0x80, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
        if (file.IsInvalid || !GetFileInformationByHandle(file, out var info)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return info.Volume + ":" + (((ulong)info.IndexHigh << 32) | info.IndexLow);
    }

    internal static string DisplayName(string path)
    {
        Guid iid = typeof(IShellItem).GUID;
        Marshal.ThrowExceptionForHR(SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out var item));
        try
        {
            Marshal.ThrowExceptionForHR(item.GetDisplayName(0, out var value));
            try { return Marshal.PtrToStringUni(value)!; } finally { Marshal.FreeCoTaskMem(value); }
        }
        finally { Marshal.FinalReleaseComObject(item); }
    }

    internal static void MakeSystemFolder(string path)
    {
        if (!PathMakeSystemFolder(path)) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    private const uint ShcneUpdateItem = 0x00002000;
    // PATHW | FLUSHNOWAIT: never block the caller on Explorer's UI thread.
    private const uint PathNowait = 0x00002005;

    internal static void Notify(string path)
    {
        // Only invalidate the affected item. Directory notifications re-enumerate
        // the whole desktop and can reorder unrelated icons.
        SHChangeNotify(ShcneUpdateItem, PathNowait, path, IntPtr.Zero);
    }

    internal static string Resource(string text)
    {
        string root = Path.Combine(AppPaths.Data, "resources");
        Directory.CreateDirectory(root);
        string name = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant() + ".dll";
        string file = Path.Combine(root, name);
        if (File.Exists(file)) return file;
        string temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        File.Copy(Path.Combine(AppPaths.Base, "ResourceSeed.dll"), temp);
        try
        {
            using var data = new MemoryStream();
            using (var writer = new BinaryWriter(data, Encoding.Unicode, true))
            {
                for (int i = 0; i < 16; i++)
                { string value = i == 1 ? text : ""; writer.Write((ushort)value.Length); writer.Write(Encoding.Unicode.GetBytes(value)); }
            }
            var handle = BeginUpdateResource(temp, false);
            if (handle == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
            byte[] bytes = data.ToArray();
            if (!UpdateResource(handle, new IntPtr(6), new IntPtr(1), 0, bytes, (uint)bytes.Length))
            { int error = Marshal.GetLastWin32Error(); EndUpdateResource(handle, true); throw new Win32Exception(error); }
            if (!EndUpdateResource(handle, false)) throw new Win32Exception(Marshal.GetLastWin32Error());
            File.Move(temp, file);
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
        return file;
    }
}
