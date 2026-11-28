// 桌面图标坐标探针：跨进程读取 explorer 桌面 ListView 每项的 (x, y)。
// 用途：量化"切换虚拟签名是否让桌面图标位移"。只读，不发送任何通知。
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

internal static class LayoutProbe
{
    private const int LVM_FIRST = 0x1000;
    private const int LVM_GETITEMCOUNT = LVM_FIRST + 4;
    private const int LVM_GETITEMPOSITION = LVM_FIRST + 16;
    private const int LVM_SETITEMPOSITION = LVM_FIRST + 15;
    private const int LVM_GETITEMTEXTW = LVM_FIRST + 115;
    private const uint LVIF_TEXT = 0x0001;
    private const int PROCESS_VM_OPERATION = 0x0008;
    private const int PROCESS_VM_READ = 0x0010;
    private const int PROCESS_VM_WRITE = 0x0020;
    private const int MEM_COMMIT = 0x1000;
    private const int MEM_RESERVE = 0x2000;
    private const int MEM_RELEASE = 0x8000;
    private const int PAGE_READWRITE = 0x04;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindow(string cls, string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string name);
    private delegate bool EnumProc(IntPtr window, IntPtr param);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr param);
    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32.dll")] private static extern IntPtr VirtualAllocEx(IntPtr process, IntPtr address, IntPtr size, int type, int protect);
    [DllImport("kernel32.dll")] private static extern bool VirtualFreeEx(IntPtr process, IntPtr address, IntPtr size, int type);
    [DllImport("kernel32.dll")] private static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
    [DllImport("kernel32.dll")] private static extern bool WriteProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr written);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);

    [StructLayout(LayoutKind.Sequential)]
    private struct LvItem
    {
        public uint mask;
        public int iItem;
        public int iSubItem;
        public uint state;
        public uint stateMask;
        public IntPtr pszText;
        public int cchTextMax;
        public int iImage;
        public IntPtr lParam;
        public int iIndent;
        public int iGroupId;
        public uint cColumns;
        public IntPtr puColumns;
        public IntPtr piColFmt;
        public int iGroup;
    }

    private static IntPtr DesktopList()
    {
        IntPtr view = FindWindowEx(FindWindow("Progman", null), IntPtr.Zero, "SHELLDLL_DefView", null);
        if (view == IntPtr.Zero)
            EnumWindows(delegate(IntPtr window, IntPtr param)
            {
                view = FindWindowEx(window, IntPtr.Zero, "SHELLDLL_DefView", null);
                return view == IntPtr.Zero;
            }, IntPtr.Zero);
        if (view == IntPtr.Zero) throw new InvalidOperationException("desktop view not found");
        IntPtr list = FindWindowEx(view, IntPtr.Zero, "SysListView32", null);
        if (list == IntPtr.Zero) throw new InvalidOperationException("desktop list not found");
        return list;
    }

    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        if (args.Length < 1 || (args[0] != "positions" && args[0] != "names" && args[0] != "move"))
        {
            Console.WriteLine("{\"error\":\"usage: LayoutProbe positions|names|move <index> <x> <y>\"}");
            return 1;
        }
        try
        {
            IntPtr list = DesktopList();
            int count = (int)SendMessage(list, LVM_GETITEMCOUNT, IntPtr.Zero, IntPtr.Zero);
            if (args[0] == "move")
            {
                if (args.Length != 4) throw new ArgumentException("move needs index x y");
                int index = int.Parse(args[1]), x = int.Parse(args[2]), y = int.Parse(args[3]);
                IntPtr packed = (IntPtr)((y << 16) | (x & 0xFFFF));
                SendMessage(list, LVM_SETITEMPOSITION, (IntPtr)index, packed);
                Console.WriteLine("{\"moved\":" + index + ",\"x\":" + x + ",\"y\":" + y + "}");
                return 0;
            }
            int pid;
            GetWindowThreadProcessId(list, out pid);
            IntPtr process = OpenProcess(PROCESS_VM_OPERATION | PROCESS_VM_READ | PROCESS_VM_WRITE, false, pid);
            if (process == IntPtr.Zero) throw new InvalidOperationException("cannot open explorer process");
            IntPtr remote = VirtualAllocEx(process, IntPtr.Zero, (IntPtr)4096, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
            if (remote == IntPtr.Zero) throw new InvalidOperationException("cannot allocate in explorer");
            try
            {
                var rows = new List<string>();
                for (int index = 0; index < count; index++)
                {
                    if (SendMessage(list, LVM_GETITEMPOSITION, (IntPtr)index, remote) == IntPtr.Zero) continue;
                    byte[] point = new byte[8];
                    IntPtr read;
                    if (!ReadProcessMemory(process, remote, point, (IntPtr)8, out read)) continue;
                    int x = BitConverter.ToInt32(point, 0), y = BitConverter.ToInt32(point, 4);
                    string name = "";
                    if (args[0] == "names") name = ReadItemText(list, process, remote, index);
                    rows.Add("{\"i\":" + index + ",\"x\":" + x + ",\"y\":" + y +
                        (args[0] == "names" ? ",\"name\":\"" + name.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"" : "") + "}");
                }
                string key = args[0] == "names" ? "items" : "positions";
                Console.WriteLine("{\"count\":" + count + ",\"" + key + "\":[" + string.Join(",", rows.ToArray()) + "]}");
                return 0;
            }
            finally { VirtualFreeEx(process, remote, IntPtr.Zero, MEM_RELEASE); CloseHandle(process); }
        }
        catch (Exception ex)
        {
            Console.WriteLine("{\"error\":\"" + ex.Message.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"}");
            return 1;
        }
    }

    // Reads the visible label through LVM_GETITEMTEXTW. Same-directory text lives in the
    // 4096-byte block allocated above (LVITEM at offset 0, label at offset 512).
    private static string ReadItemText(IntPtr list, IntPtr process, IntPtr remote, int index)
    {
        IntPtr labelBuffer = (IntPtr)(remote.ToInt64() + 512);
        LvItem item = new LvItem
        {
            mask = LVIF_TEXT, iItem = index, iSubItem = 0,
            pszText = labelBuffer, cchTextMax = 260
        };
        int size = Marshal.SizeOf(typeof(LvItem));
        byte[] raw = new byte[size];
        IntPtr written;
        IntPtr localItem = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(item, localItem, false);
            Marshal.Copy(localItem, raw, 0, size);
        }
        finally { Marshal.FreeHGlobal(localItem); }
        if (!WriteProcessMemory(process, remote, raw, (IntPtr)size, out written)) return "";
        if (SendMessage(list, LVM_GETITEMTEXTW, (IntPtr)index, remote) == IntPtr.Zero) return "";
        byte[] text = new byte[520];
        IntPtr read;
        if (!ReadProcessMemory(process, labelBuffer, text, (IntPtr)text.Length, out read)) return "";
        string value = Encoding.Unicode.GetString(text);
        int end = value.IndexOf('\0');
        return end >= 0 ? value.Substring(0, end) : value;
    }
}
