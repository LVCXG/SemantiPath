using System.Runtime.InteropServices;

namespace SemantiPath;

// Use Shell item identities, not translated labels or ListView indexes. No remote
// memory allocation and no changes to auto-arrange, grid, sorting, or selection.
internal static class DesktopLayout
{
    [StructLayout(LayoutKind.Sequential)]
    internal struct Point { public int X, Y; }
    internal sealed record Snapshot(Dictionary<string, Point> Items, bool AutoArrange)
    {
        internal Dictionary<string, string> Identities { get; init; } = new(StringComparer.Ordinal);
        internal Point Spacing { get; init; }
    }
    internal sealed record RestoreResult(int Corrected, bool MembershipChanged)
    {
        // Auto-arrange is a user setting we never change. When it controls icon
        // positions the Shell re-sorts by the new label; report it instead of
        // throwing so the operation succeeds with a visible warning.
        internal bool AutoArrangeControlled { get; init; }
    }

    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IServiceProvider
    { [PreserveSig] int QueryService(ref Guid service, ref Guid iid, out IntPtr result); }

    [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellBrowser
    {
        [PreserveSig] int GetWindow(out IntPtr window);
        [PreserveSig] int ContextSensitiveHelp(bool enter);
        [PreserveSig] int InsertMenus(IntPtr menu, IntPtr widths);
        [PreserveSig] int SetMenu(IntPtr menu, IntPtr reserved, IntPtr window);
        [PreserveSig] int RemoveMenus(IntPtr menu);
        [PreserveSig] int SetStatusText([MarshalAs(UnmanagedType.LPWStr)] string text);
        [PreserveSig] int EnableModeless(bool enable);
        [PreserveSig] int TranslateAccelerator(IntPtr message, ushort id);
        [PreserveSig] int BrowseObject(IntPtr pidl, uint flags);
        [PreserveSig] int GetViewStateStream(uint mode, out IntPtr stream);
        [PreserveSig] int GetControlWindow(uint id, out IntPtr window);
        [PreserveSig] int SendControlMessage(uint id, uint message, IntPtr wparam, IntPtr lparam, out IntPtr result);
        [PreserveSig] int QueryActiveShellView(out IntPtr view);
    }

    [ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellFolder { }

    [ComImport, Guid("CDE725B0-CCC9-4519-917E-325D72FAB4CE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFolderView
    {
        [PreserveSig] int GetCurrentViewMode(out uint mode);
        [PreserveSig] int SetCurrentViewMode(uint mode);
        [PreserveSig] int GetFolder(ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IShellFolder folder);
        [PreserveSig] int Item(int index, out IntPtr child);
        [PreserveSig] int ItemCount(uint flags, out int count);
        [PreserveSig] int Items(uint flags, ref Guid iid, out IntPtr items);
        [PreserveSig] int GetSelectionMarkedItem(out int index);
        [PreserveSig] int GetFocusedItem(out int index);
        [PreserveSig] int GetItemPosition(IntPtr child, out Point point);
        [PreserveSig] int GetSpacing(out Point point);
        [PreserveSig] int GetDefaultSpacing(out Point point);
        [PreserveSig] int GetAutoArrange();
        [PreserveSig] int SelectItem(int index, uint flags);
        [PreserveSig] int SelectAndPositionItems(uint count,
            [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] IntPtr[] children,
            [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] Point[] points, uint flags);
    }
    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        [PreserveSig] int BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        [PreserveSig] int GetParent(out IntPtr parent);
        [PreserveSig] int GetDisplayName(uint kind, out IntPtr name);
    }
    [DllImport("shell32.dll", PreserveSig = true)]
    private static extern int SHCreateItemWithParent(IntPtr parent, IShellFolder folder, IntPtr child, ref Guid iid, out IShellItem item);
    [DllImport("shell32.dll")]
    private static extern uint ILGetSize(IntPtr child);
    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int key);

    private static IFolderView Open()
    {
        object? windows = null, desktop = null, browserObject = null;
        try
        {
            windows = Activator.CreateInstance(Type.GetTypeFromCLSID(new("9BA05972-F6A8-11CF-A442-00A0C90A8F39"))!)!;
            object location = 0, reserved = Type.Missing;
            int window;
            desktop = ((dynamic)windows).FindWindowSW(ref location, ref reserved, 8, out window, 1);
            if (desktop == null) throw new IOException("Explorer desktop is unavailable.");
            Guid service = new("4C96BE40-915C-11CF-99D3-00AA004AE837"), iid = typeof(IShellBrowser).GUID;
            Marshal.ThrowExceptionForHR(((IServiceProvider)desktop).QueryService(ref service, ref iid, out var browser));
            try { browserObject = Marshal.GetObjectForIUnknown(browser); } finally { Marshal.Release(browser); }
            Marshal.ThrowExceptionForHR(((IShellBrowser)browserObject).QueryActiveShellView(out var view));
            try { return (IFolderView)Marshal.GetObjectForIUnknown(view); } finally { Marshal.Release(view); }
        }
        finally
        {
            if (browserObject != null) Marshal.ReleaseComObject(browserObject);
            if (desktop != null) Marshal.ReleaseComObject(desktop);
            if (windows != null) Marshal.ReleaseComObject(windows);
        }
    }

    private static string Identity(IShellFolder folder, IntPtr child, Dictionary<string, string> cache)
    {
        uint size = ILGetSize(child);
        if (size < 2 || size > 65536) throw new IOException("Invalid Shell item identity.");
        byte[] bytes = new byte[size];
        Marshal.Copy(child, bytes, 0, bytes.Length);
        string key = Convert.ToHexString(bytes);
        if (cache.TryGetValue(key, out string? cached)) return cached;
        Guid iid = typeof(IShellItem).GUID;
        Marshal.ThrowExceptionForHR(SHCreateItemWithParent(IntPtr.Zero, folder, child, ref iid, out var item));
        try
        {
            Marshal.ThrowExceptionForHR(item.GetDisplayName(0x80028000, out var name)); // DESKTOPABSOLUTEPARSING
            try { return cache[key] = Marshal.PtrToStringUni(name)!; } finally { Marshal.FreeCoTaskMem(name); }
        }
        finally { Marshal.ReleaseComObject(item); }
    }

    internal static Snapshot Capture()
    {
        Snapshot? previous = null;
        var cache = new Dictionary<string, string>(StringComparer.Ordinal);
        for (int attempt = 0; attempt < 5; attempt++)
        {
            var current = CaptureOnce(cache);
            if (current != null && previous != null && current.AutoArrange == previous.AutoArrange &&
                current.Items.Count == previous.Items.Count && current.Items.All(item => previous.Items.TryGetValue(item.Key, out var point) && point.X == item.Value.X && point.Y == item.Value.Y))
                return current;
            previous = current;
            Thread.Sleep(30);
        }
        throw new IOException("桌面正在变化，未取得稳定布局快照；请待排列完成后重试。");
    }

    private static Snapshot? CaptureOnce(Dictionary<string, string> cache)
    {
        var view = Open();
        IShellFolder? folder = null;
        try
        {
            Guid iid = typeof(IShellFolder).GUID;
            Marshal.ThrowExceptionForHR(view.GetFolder(ref iid, out folder));
            Marshal.ThrowExceptionForHR(view.ItemCount(2, out int count));
            var points = new Dictionary<string, Point>(StringComparer.OrdinalIgnoreCase);
            for (int index = 0; index < count; index++)
            {
                Marshal.ThrowExceptionForHR(view.Item(index, out var child));
                try
                {
                    Marshal.ThrowExceptionForHR(view.GetItemPosition(child, out var point));
                    points.TryAdd(Identity(folder, child, cache), point);
                }
                finally { Marshal.FreeCoTaskMem(child); }
            }
            Marshal.ThrowExceptionForHR(view.ItemCount(2, out int after));
            Marshal.ThrowExceptionForHR(view.GetSpacing(out var spacing));
            return after == count && points.Count == count ? new(points, view.GetAutoArrange() == 0) { Identities = cache, Spacing = spacing } : null;
        }
        finally { if (folder != null) Marshal.ReleaseComObject(folder); Marshal.ReleaseComObject(view); }
    }

    internal static RestoreResult Restore(Snapshot snapshot)
    {
        var view = Open();
        IShellFolder? folder = null;
        var children = new List<IntPtr>();
        var points = new List<Point>();
        var identities = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        int changed = 0;
        try
        {
            Guid iid = typeof(IShellFolder).GUID;
            Marshal.ThrowExceptionForHR(view.GetFolder(ref iid, out folder));
            Marshal.ThrowExceptionForHR(view.ItemCount(2, out int count));
            for (int index = 0; index < count; index++)
            {
                Marshal.ThrowExceptionForHR(view.Item(index, out var child));
                bool keep = false;
                try
                {
                    string identity = Identity(folder, child, snapshot.Identities);
                    if (!identities.Add(identity) || !snapshot.Items.TryGetValue(identity, out var target)) continue;
                    Marshal.ThrowExceptionForHR(view.GetItemPosition(child, out var current));
                    if (current.X != target.X || current.Y != target.Y) changed++;
                    children.Add(child); points.Add(target); keep = true;
                }
                finally { if (!keep) Marshal.FreeCoTaskMem(child); }
            }
            Marshal.ThrowExceptionForHR(view.ItemCount(2, out int after));
            if (after != count || identities.Count != count || !identities.SetEquals(snapshot.Items.Keys)) return new(0, true);
            Marshal.ThrowExceptionForHR(view.GetSpacing(out var spacing));
            if (snapshot.Spacing.X > 0 && (snapshot.Spacing.X != spacing.X || snapshot.Spacing.Y != spacing.Y)) return new(0, true);
            if ((GetAsyncKeyState(1) & 0x8000) != 0 || (GetAsyncKeyState(2) & 0x8000) != 0) return new(0, true);
            if (changed > 0)
            {
                // Auto-arrange (S_OK == 0) means the Shell owns icon positions and will
                // re-sort by the new label. Never override the user's setting; report it
                // so callers can show a warning instead of surfacing a failed operation.
                if (view.GetAutoArrange() == 0) return new(0, false) { AutoArrangeControlled = true };
                Marshal.ThrowExceptionForHR(view.SelectAndPositionItems((uint)children.Count, children.ToArray(), points.ToArray(), 0x80));
            }
            return new(changed, false);
        }
        finally
        {
            foreach (var child in children) Marshal.FreeCoTaskMem(child);
            if (folder != null) Marshal.ReleaseComObject(folder);
            Marshal.ReleaseComObject(view);
        }
    }
}
