using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

// Changes only uniquely named test objects; never restarts Explorer.
internal static class DesktopProbe
{
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static readonly string Desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
    private static readonly List<string> Owned = new List<string>();
    private static readonly List<object> Results = new List<object>();
    private static string output, token;
    private static IntPtr desktopList;
    private static FileAttributes originalDesktopAttributes, originalIniAttributes;
    private static byte[] originalIni;
    private static int[] explorerBefore;
    private static string WindowsBuild { get { return Convert.ToString(Microsoft.Win32.Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion", "CurrentBuild", "unknown")) + "." + Convert.ToString(Microsoft.Win32.Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion", "UBR", "unknown")); } }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    private static extern int SHSetLocalizedName(string path, string module, int resourceId);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    private static extern int SHRemoveLocalizedName(string path);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    private static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern void SHChangeNotify(uint eventId, uint flags, string item1, IntPtr item2);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindow(string className, string caption);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string caption);
    private delegate bool WindowCallback(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(WindowCallback callback, IntPtr parameter);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibraryEx(string file, IntPtr reserved, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int LoadString(IntPtr module, uint id, StringBuilder buffer, int count);
    [DllImport("kernel32.dll")]
    private static extern bool FreeLibrary(IntPtr module);
    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool PathMakeSystemFolder(string path);

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        [PreserveSig] int BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        [PreserveSig] int GetParent(out IShellItem parent);
        [PreserveSig] int GetDisplayName(uint kind, out IntPtr name);
        [PreserveSig] int GetAttributes(uint mask, out uint attributes);
        [PreserveSig] int Compare(IShellItem other, uint hint, out int order);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        Console.InputEncoding = new UTF8Encoding(false);
        try
        {
            desktopList = FindDesktopList();
            if (args.Length == 1 && args[0] == "watch")
            {
                ReadDesktopNames();
                Write(new { ready = true });
                string line;
                while ((line = Console.ReadLine()) != null)
                {
                    var request = Json.Deserialize<Dictionary<string, string>>(line);
                    string target = Path.GetFullPath(request["path"]);
                    string kind = Directory.Exists(target) ? "folder" : Path.GetExtension(target).TrimStart('.');
                    var seen = WaitForLabel(request["expected"], kind, 1800);
                    Write(new { found = seen.found, count = ReadDesktopNames().Count(name => EqualLabel(name, request["expected"], kind)), milliseconds = seen.elapsed, shell = ShellName(target, 0), path = ShellName(target, 0x80058000) });
                }
                return 0;
            }
            if (args.Length == 3 && args[0] == "observe")
            {
                string target = Path.GetFullPath(args[1]);
                string kind = Directory.Exists(target) ? "folder" : Path.GetExtension(target).TrimStart('.');
                var seen = WaitForLabel(args[2], kind, 1800);
                Write(new { found = seen.found, milliseconds = seen.elapsed, shell = ShellName(target, 0), path = ShellName(target, 0x80058000) });
                return seen.found ? 0 : 2;
            }
            if (args.Length == 0 || args[0] == "info")
            {
                Write(new { kind = "environment", desktop = Desktop, listWindow = desktopList.ToInt64(),
                    visibleItems = ReadDesktopNames().Count, desktopAttributes = File.GetAttributes(Desktop).ToString(),
                    explorer = ExplorerIds(), windowsBuild = WindowsBuild });
                return 0;
            }
            if (args.Length == 2 && args[0] == "recover")
            {
                output = Path.GetFullPath(args[1]);
                var saved = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(output, "recovery.json")));
                if ((string)saved["desktop"] != Desktop) throw new IOException("Recovery belongs to a different desktop.");
                token = (string)saved["token"];
                if (token.Length != 8 || token.Any(c => !Uri.IsHexDigit(c))) throw new IOException("Invalid recovery token.");
                originalDesktopAttributes = (FileAttributes)Convert.ToInt32(saved["desktopAttributes"]);
                originalIniAttributes = (FileAttributes)Convert.ToInt32(saved["iniAttributes"]);
                originalIni = (bool)saved["iniExisted"] ? File.ReadAllBytes(Path.Combine(output, "desktop.ini.before.bin")) : null;
                foreach (string kind in new[] { "folder", "lnk", "txt", "pdf", "docx", "png", "zip", "js" })
                    Owned.Add(Path.Combine(Desktop, "SemantiPathProbe_" + token + "_" + kind + (kind == "folder" ? "" : "." + kind)));
                Cleanup();
                Write(new { kind = "recovered", token, attributesRestored = File.GetAttributes(Desktop) == originalDesktopAttributes });
                return 0;
            }
            if (args.Length != 3 || args[0] != "run")
                throw new ArgumentException("Usage: DesktopProbe run <output directory> <ResourceSeed.cs>");
            output = Path.GetFullPath(args[1]);
            Directory.CreateDirectory(output);
            token = Guid.NewGuid().ToString("N").Substring(0, 8);
            explorerBefore = ExplorerIds();
            originalDesktopAttributes = File.GetAttributes(Desktop);
            string desktopIni = Path.Combine(Desktop, "desktop.ini");
            originalIni = File.Exists(desktopIni) ? File.ReadAllBytes(desktopIni) : null;
            originalIniAttributes = File.Exists(desktopIni) ? File.GetAttributes(desktopIni) : 0;
            if (originalIni != null) File.WriteAllBytes(Path.Combine(output, "desktop.ini.before.bin"), originalIni);
            File.WriteAllText(Path.Combine(output, "recovery.json"), Json.Serialize(new { token, desktop = Desktop,
                desktopAttributes = (int)originalDesktopAttributes, iniExisted = originalIni != null,
                iniAttributes = (int)originalIniAttributes }), new UTF8Encoding(false));
            try
            {
                if (!PathMakeSystemFolder(Desktop)) throw new IOException("Cannot enable documented desktop.ini handling: " + Marshal.GetLastWin32Error());
                foreach (string kind in new[] { "folder", "lnk", "txt", "pdf", "docx", "png", "zip", "js" })
                    ProbeKind(kind, Path.GetFullPath(args[2]));
            }
            finally { Cleanup(); }
            bool explorerUnchanged = explorerBefore.SequenceEqual(ExplorerIds());
            File.WriteAllText(Path.Combine(output, "results.json"), Json.Serialize(new { token,
                windowsBuild = WindowsBuild, explorerBefore, explorerAfter = ExplorerIds(),
                explorerUnchanged, originalIniRestored = SameBytes(originalIni, File.Exists(desktopIni) ? File.ReadAllBytes(desktopIni) : null),
                desktopAttributesRestored = File.GetAttributes(Desktop) == originalDesktopAttributes, results = Results }), new UTF8Encoding(false));
            Write(new { kind = "complete", explorerUnchanged, report = Path.Combine(output, "results.json") });
            return explorerUnchanged ? 0 : 2;
        }
        catch (Exception ex) { Write(new { kind = "fatal", error = ex.ToString() }); return 1; }
    }

    private static void ProbeKind(string kind, string seed)
    {
        string name = "SemantiPathProbe_" + token + "_" + kind + (kind == "folder" ? "" : "." + kind);
        string target = Path.Combine(Desktop, name);
        if (Directory.Exists(target) || File.Exists(target)) throw new IOException("Test name already exists.");
        Owned.Add(target);
        if (kind == "folder") Directory.CreateDirectory(target);
        else if (kind == "lnk")
        {
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic shortcut = shell.CreateShortcut(target);
            shortcut.TargetPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "notepad.exe");
            shortcut.Save();
            Marshal.FinalReleaseComObject(shortcut);
            Marshal.FinalReleaseComObject(shell);
        }
        else CreateSample(target, kind);
        string hash = kind == "folder" ? null : Hash(target);
        var baseline = WaitForLabel(name, kind, 3000);
        Write(new { kind = "baseline", type = kind, visible = baseline.found, milliseconds = baseline.elapsed, shell = ShellName(target, 0) });
        // Shell appends ordinary file extensions to the localized resource string.
        string suffix = "";
        string[] labels = Enumerable.Range(0, 20).Select(i => (i % 2 == 0 ? "签名验证_" : "Signature_") + token + "_" + kind + "_" + i + suffix).ToArray();
        var phases = new List<object>();
        bool passed = baseline.found;
        foreach (string label in labels)
        {
            string module = BuildResource(label, seed);
            Stopwatch timer = Stopwatch.StartNew();
            int hr = SHSetLocalizedName(target, module, 1);
            Notify(target);
            string shellName = ShellName(target, 0);
            var seen = WaitForLabel(label, kind, 1500);
            long elapsed = timer.ElapsedMilliseconds;
            bool success = hr >= 0 && EqualLabel(shellName, label, kind) && seen.found && elapsed <= 1000;
            passed &= success;
            var phase = new { phase = "set", type = kind, expected = label, hresult = "0x" + hr.ToString("X8"),
                shell = shellName, desktopVisible = seen.found, milliseconds = elapsed, passed = success };
            phases.Add(phase); Write(phase);
        }
        Stopwatch timerOff = Stopwatch.StartNew();
        int removeHr = SHRemoveLocalizedName(target);
        Notify(target);
        var removed = WaitForLabel(name, kind, 1500);
        string restoredName = ShellName(target, 0);
        bool restored = removeHr >= 0 && removed.found && EqualLabel(restoredName, name, kind) && timerOff.ElapsedMilliseconds <= 1000;
        passed &= restored;
        bool integrity = (kind == "folder" || Hash(target) == hash) && ShellName(target, 0x80058000) == target;
        passed &= integrity;
        Write(new { phase = "remove", type = kind, hresult = "0x" + removeHr.ToString("X8"), shell = restoredName,
            desktopVisible = removed.found, milliseconds = timerOff.ElapsedMilliseconds, passed = restored });
        Results.Add(new { type = kind, passed, integrity, baselineVisible = baseline.found, phases,
            restored, actualDesktopNames = ReadDesktopNames().Where(x => x.Contains(token)).ToArray() });
        File.WriteAllText(Path.Combine(output, "partial-results.json"), Json.Serialize(Results), new UTF8Encoding(false));
        Write(new { kind = "type-complete", type = kind, passed, integrity });
    }

    private static void CreateSample(string target, string kind)
    {
        if (kind == "png")
            File.WriteAllBytes(target, Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2S8AAAAASUVORK5CYII="));
        else if (kind == "zip" || kind == "docx")
        {
            using (var archive = new ZipArchive(File.Create(target), ZipArchiveMode.Create))
            {
                if (kind == "zip") WriteZipEntry(archive, "probe.txt", "SemantiPath probe " + token);
                else
                {
                    WriteZipEntry(archive, "[Content_Types].xml", "<?xml version=\"1.0\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>");
                    WriteZipEntry(archive, "_rels/.rels", "<?xml version=\"1.0\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>");
                    WriteZipEntry(archive, "word/document.xml", "<?xml version=\"1.0\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>SemantiPath probe</w:t></w:r></w:p></w:body></w:document>");
                }
            }
        }
        else if (kind == "pdf")
        {
            var pdf = new StringBuilder("%PDF-1.4\n");
            var offsets = new List<int> { 0 };
            string[] bodies = { "<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
                "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Resources<<>>/Contents 4 0 R>>", "<</Length 0>>\nstream\n\nendstream" };
            for (int i = 0; i < bodies.Length; i++) { offsets.Add(pdf.Length); pdf.Append((i + 1) + " 0 obj\n" + bodies[i] + "\nendobj\n"); }
            int xref = pdf.Length;
            pdf.Append("xref\n0 5\n0000000000 65535 f \n");
            foreach (int offset in offsets.Skip(1)) pdf.Append(offset.ToString("D10") + " 00000 n \n");
            pdf.Append("trailer\n<</Size 5/Root 1 0 R>>\nstartxref\n" + xref + "\n%%EOF\n");
            File.WriteAllText(target, pdf.ToString(), Encoding.ASCII);
        }
        else File.WriteAllText(target, kind == "js" ? "// SemantiPath probe\n" : "SemantiPath probe " + token, new UTF8Encoding(false));
    }

    private static void WriteZipEntry(ZipArchive archive, string name, string content)
    { using (var writer = new StreamWriter(archive.CreateEntry(name).Open(), new UTF8Encoding(false))) writer.Write(content); }

    private static string BuildResource(string text, string seed)
    {
        string id = BitConverter.ToString(SHA256.Create().ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-", "").Substring(0, 12);
        string res = Path.Combine(output, "label-" + id + ".res");
        string dll = Path.Combine(output, "label-" + id + ".dll");
        using (var file = new BinaryWriter(File.Create(res)))
        {
            WriteResourceHeader(file, 0, 0, 0);
            byte[] data;
            using (var memory = new MemoryStream())
            using (var writer = new BinaryWriter(memory, Encoding.Unicode))
            {
                for (int i = 0; i < 16; i++)
                {
                    string value = i == 1 ? text : "";
                    writer.Write((ushort)value.Length); writer.Write(Encoding.Unicode.GetBytes(value));
                }
                data = memory.ToArray();
            }
            WriteResourceHeader(file, data.Length, 6, 1); file.Write(data);
            while (file.BaseStream.Position % 4 != 0) file.Write((byte)0);
        }
        string compiler = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), @"Microsoft.NET\Framework64\v4.0.30319\csc.exe");
        var info = new ProcessStartInfo(compiler, "/nologo /target:library /out:\"" + dll + "\" /win32res:\"" + res + "\" \"" + seed + "\"")
        { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        using (var process = Process.Start(info))
        {
            string stdout = process.StandardOutput.ReadToEnd(), stderr = process.StandardError.ReadToEnd();
            if (!process.WaitForExit(15000) || process.ExitCode != 0) throw new IOException("Resource compile failed: " + stdout + stderr);
        }
        IntPtr module = LoadLibraryEx(dll, IntPtr.Zero, 2);
        if (module == IntPtr.Zero) throw new IOException("Cannot load resource module: " + Marshal.GetLastWin32Error());
        try
        {
            var buffer = new StringBuilder(512);
            if (LoadString(module, 1, buffer, buffer.Capacity) == 0 || buffer.ToString() != text)
                throw new IOException("Resource string readback mismatch.");
        }
        finally { FreeLibrary(module); }
        return dll;
    }

    private static void WriteResourceHeader(BinaryWriter writer, int size, ushort type, ushort name)
    {
        writer.Write(size); writer.Write(32); writer.Write((ushort)0xffff); writer.Write(type);
        writer.Write((ushort)0xffff); writer.Write(name); writer.Write(0);
        writer.Write((ushort)0x1030); writer.Write((ushort)0); writer.Write(0); writer.Write(0);
    }

    private static string ShellName(string target, uint kind)
    {
        Guid iid = typeof(IShellItem).GUID; IShellItem item;
        int hr = SHCreateItemFromParsingName(target, IntPtr.Zero, ref iid, out item);
        if (hr < 0) return "HRESULT:0x" + hr.ToString("X8");
        try
        {
            IntPtr value; hr = item.GetDisplayName(kind, out value);
            if (hr < 0) return "HRESULT:0x" + hr.ToString("X8");
            try { return Marshal.PtrToStringUni(value); }
            finally { Marshal.FreeCoTaskMem(value); }
        }
        finally { Marshal.FinalReleaseComObject(item); }
    }

    private static IntPtr FindDesktopList()
    {
        IntPtr view = FindWindowEx(FindWindow("Progman", null), IntPtr.Zero, "SHELLDLL_DefView", null);
        if (view == IntPtr.Zero) EnumWindows(delegate(IntPtr window, IntPtr ignored)
        { view = FindWindowEx(window, IntPtr.Zero, "SHELLDLL_DefView", null); return view == IntPtr.Zero; }, IntPtr.Zero);
        IntPtr list = FindWindowEx(view, IntPtr.Zero, "SysListView32", null);
        if (list == IntPtr.Zero) throw new InvalidOperationException("The real Explorer desktop list is unavailable.");
        return list;
    }

    private static List<string> ReadDesktopNames()
    {
        var root = AutomationElement.FromHandle(desktopList);
        var items = root.FindAll(TreeScope.Children, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem));
        var result = new List<string>();
        foreach (AutomationElement item in items) result.Add(item.Current.Name);
        return result;
    }

    private sealed class Visibility { public bool found; public long elapsed; }
    private static Visibility WaitForLabel(string label, string kind, int timeout)
    {
        Stopwatch timer = Stopwatch.StartNew();
        do
        {
            if (ReadDesktopNames().Any(x => EqualLabel(x, label, kind))) return new Visibility { found = true, elapsed = timer.ElapsedMilliseconds };
            Thread.Sleep(50);
        } while (timer.ElapsedMilliseconds < timeout);
        return new Visibility { found = false, elapsed = timer.ElapsedMilliseconds };
    }

    private static bool EqualLabel(string actual, string expected, string kind)
    {
        return actual == expected || kind != "folder" && (actual == Path.GetFileNameWithoutExtension(expected) ||
            !expected.EndsWith("." + kind, StringComparison.OrdinalIgnoreCase) && actual == expected + "." + kind);
    }

    private static void Notify(string target)
    {
        // PATHW | FLUSHNOWAIT; neither notification claims that the object was renamed.
        SHChangeNotify(0x00002000, 0x00003005, target, IntPtr.Zero);
        SHChangeNotify(0x00001000, 0x00003005, Path.GetDirectoryName(target), IntPtr.Zero);
    }

    private static void Cleanup()
    {
        var errors = new List<string>();
        foreach (string target in Owned)
        {
            if (Path.GetDirectoryName(target) != Desktop || !Path.GetFileName(target).StartsWith("SemantiPathProbe_" + token + "_", StringComparison.Ordinal))
                throw new IOException("Refusing to clean a path not owned by this probe.");
            if (!File.Exists(target) && !Directory.Exists(target)) continue;
            try
            {
                if ((File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0) throw new IOException("Unexpected reparse point.");
                SHRemoveLocalizedName(target); Notify(target);
                File.SetAttributes(target, FileAttributes.Normal);
                if (Directory.Exists(target))
                {
                    foreach (string child in Directory.EnumerateFiles(target))
                    {
                        if (Path.GetFileName(child) != "desktop.ini") throw new IOException("Unexpected file in test directory.");
                        File.SetAttributes(child, FileAttributes.Normal); File.Delete(child);
                    }
                    Directory.Delete(target, false);
                }
                else File.Delete(target);
            }
            catch (Exception ex) { errors.Add(target + ": " + ex.Message); }
        }
        string ini = Path.Combine(Desktop, "desktop.ini");
        byte[] current = File.Exists(ini) ? File.ReadAllBytes(ini) : null;
        if (IniValues(current).SequenceEqual(IniValues(originalIni)))
        {
            if (File.Exists(ini)) File.SetAttributes(ini, File.GetAttributes(ini) & ~(FileAttributes.ReadOnly | FileAttributes.Hidden | FileAttributes.System));
            if (originalIni == null) { if (File.Exists(ini)) File.Delete(ini); }
            else { File.WriteAllBytes(ini, originalIni); File.SetAttributes(ini, originalIniAttributes); }
            File.SetAttributes(Desktop, originalDesktopAttributes);
        }
        else Write(new { kind = "cleanup-conflict", error = "Unrelated desktop.ini values changed; kept original backup and current file." });
        SHChangeNotify(0x00001000, 0x00003005, Desktop, IntPtr.Zero);
        if (errors.Count > 0) throw new IOException(string.Join("; ", errors));
    }

    private static string[] IniValues(byte[] bytes)
    {
        if (bytes == null) return new string[0];
        string text = bytes.Length >= 2 && bytes[0] == 255 && bytes[1] == 254 ? Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2) : Encoding.UTF8.GetString(bytes);
        string section = ""; var values = new List<string>();
        foreach (string raw in text.Split('\n'))
        {
            string line = raw.Trim().TrimStart('\ufeff');
            if (line.StartsWith("[") && line.EndsWith("]")) section = line.ToLowerInvariant();
            else if (line.Contains("=") && !line.StartsWith(";")) values.Add(section + line);
        }
        return values.OrderBy(x => x, StringComparer.Ordinal).ToArray();
    }

    private static bool SameBytes(byte[] a, byte[] b) { return a == null ? b == null : b != null && a.SequenceEqual(b); }
    private static string Hash(string file) { using (var hash = SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(File.ReadAllBytes(file))).Replace("-", ""); }
    private static int[] ExplorerIds() { return Process.GetProcessesByName("explorer").Select(x => x.Id).OrderBy(x => x).ToArray(); }
    private static void Write(object value) { Console.WriteLine(Json.Serialize(value)); }
}
