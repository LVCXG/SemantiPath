using System.Runtime.InteropServices;
using System.Text.Json;

namespace SemantiPath;

internal sealed class RecoveryJournal
{
    public int Version { get; set; } = 1;
    public Dictionary<string, HostBackup> Hosts { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public List<DisplayBackup> Entries { get; set; } = [];
}
internal sealed class HostBackup
{
    public string Directory { get; set; } = "";
    public string FileKey { get; set; } = "";
    public byte[]? OriginalIni { get; set; }
    public FileAttributes? IniAttributes { get; set; }
    public FileAttributes Attributes { get; set; }
}
internal sealed class DisplayBackup
{
    public string Id { get; set; } = "";
    public string Path { get; set; } = "";
    public string FileKey { get; set; } = "";
    public string Host { get; set; } = "";
    public string Section { get; set; } = "";
    public string Key { get; set; } = "";
    public string? Before { get; set; }
    public string? Installed { get; set; }
    public string? PreviousDisplayName { get; set; }
    /// <summary>Label written to the Shell, so a restore can map it back to the real file name.</summary>
    public string? DisplayLabel { get; set; }
}

internal sealed class DisplayManager
{
    private string JournalPath => Path.Combine(AppPaths.Data, "display-recovery.json");
    private RecoveryJournal journal;
    internal DisplayManager()
    {
        journal = AppPaths.Load(JournalPath, () => new RecoveryJournal());
        if (journal.Version != 1) throw new IOException("Unsupported display recovery journal. Keep this file and use the matching app version.");
        journal.Hosts = new(journal.Hosts, StringComparer.OrdinalIgnoreCase);
    }
    internal static bool Supported(string path)
    {
        if (Environment.OSVersion.Version.Build < 26100) return false;
        if (Directory.Exists(path)) return true;
        if (!File.Exists(path)) return false;
        string name = Path.GetFileName(path);
        // The file name is a desktop.ini key. Keep our metadata and ambiguous keys out of it.
        if (name.Equals("desktop.ini", StringComparison.OrdinalIgnoreCase) ||
            name.Equals(".alias.json", StringComparison.OrdinalIgnoreCase) ||
            name.Equals(".alias.json.v0-backup", StringComparison.OrdinalIgnoreCase) ||
            name != name.Trim() || name.Contains('=') || name.StartsWith(';')) return false;
        string? parent = Path.GetDirectoryName(ShellNative.LongPath(path));
        if (string.Equals(parent, ShellNative.DesktopPath(), StringComparison.OrdinalIgnoreCase) ||
            string.Equals(parent, Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory), StringComparison.OrdinalIgnoreCase))
        {
            string[] supported = { ".lnk", ".txt", ".pdf", ".docx", ".png", ".zip", ".js",
                ".url", ".md", ".markdown", ".json", ".log", ".csv", ".html", ".htm", ".xml", ".yaml", ".yml",
                ".xlsx", ".pptx", ".xls", ".doc", ".odt", ".rtf", ".epub",
                ".jpg", ".jpeg", ".gif", ".bmp", ".svg", ".ico", ".webp", ".tiff",
                ".mp3", ".wav", ".flac", ".mp4", ".avi", ".mkv", ".mov",
                ".exe", ".dll", ".bat", ".ps1", ".cmd", ".sh", ".py", ".java", ".c", ".cpp", ".h", ".go", ".rs" };
            string extension = Path.GetExtension(name);
            // Extensionless desktop files are addressable too: the whole file name is the
            // LocalizedFileNames key, so an empty extension is valid.
            return extension.Length == 0 || supported.Contains(extension, StringComparer.OrdinalIgnoreCase);
        }
        return Path.GetPathRoot(path) is { Length: 3 } root && new DriveInfo(root).DriveType != DriveType.Network;
    }

    private void Save() => AppPaths.WriteJson(JournalPath, journal);

    private static bool SameValue(string? left, string? right)
    {
        if (string.Equals(left, right, StringComparison.Ordinal)) return true;
        if (string.IsNullOrEmpty(left) || string.IsNullOrEmpty(right)) return false;
        return string.Equals(Canonical(left), Canonical(right), StringComparison.OrdinalIgnoreCase);
    }

    private static string Canonical(string value)
    {
        string trimmed = value.Trim();
        if (!trimmed.StartsWith('@')) return trimmed;
        int comma = trimmed.LastIndexOf(',');
        if (comma < 2) return trimmed;
        string file = ShellNative.LongPath(trimmed[1..comma].Trim().Trim('"'));
        return "@" + file + "," + trimmed[(comma + 1)..].Trim();
    }

    internal IReadOnlyList<DisplayBackup> Active => journal.Entries;
    internal IReadOnlyList<string> LegacyErrors { get; private set; } = [];

    private sealed class ApplyJob
    {
        public string Target = "", Label = "", Extension = "", Host = "", FileKey = "", Resource = "";
        public bool Folder, NeedsUnicode;
    }

    internal object Apply(JsonElement[] entries, string? language)
    {
        var results = new List<object>();
        var jobs = new List<ApplyJob>();
        var iniCache = new Dictionary<string, IniDocument>(StringComparer.OrdinalIgnoreCase);
        // Phase 1 plans and persists the recovery journal exactly once. Touching desktop.ini or
        // the file system per entry made each switch slow and made Explorer rescan the desktop.
        foreach (var entry in entries)
        {
            string target = entry.GetProperty("path").GetString()!;
            string id = entry.TryGetProperty("id", out var identity) ? identity.GetString() ?? "" : "";
            if (entry.GetProperty("pathState").GetString() != "valid")
            { results.Add(new { path = target, status = "stale", message = "对象身份待确认" }); continue; }
            if (!Supported(target))
            { results.Add(new { path = target, status = "unsupported", message = "此项目暂不可同步到 Windows，签名仍可检索" }); continue; }
            try
            {
                string label = SavedLabel(entry, language);
                if (string.IsNullOrWhiteSpace(label)) continue;
                if (label.Length > 120 || label.Any(char.IsControl)) throw new IOException("桌面名称必须为 1–120 个字符的单行文本");
                string extension = System.IO.Path.GetExtension(target);
                bool folder = Directory.Exists(target);
                if (!folder && label.EndsWith(extension, StringComparison.OrdinalIgnoreCase) && extension.Length > 0)
                    label = label[..^extension.Length];
                string host = folder ? target : System.IO.Path.GetDirectoryName(target)!;
                string iniPath = System.IO.Path.Combine(host, "desktop.ini");
                string key = folder ? "LocalizedResourceName" : System.IO.Path.GetFileName(target);
                string section = folder ? ".ShellClassInfo" : "LocalizedFileNames";
                string fileKey = ShellNative.FileKey(target);
                if (!entry.TryGetProperty("identity", out var fingerprint) ||
                    fingerprint.GetProperty("dev").ToString() + ":" + fingerprint.GetProperty("ino").ToString() != fileKey)
                    throw new IOException("目标文件身份已变化，请确认后重新绑定，未修改其显示名");
                var backup = journal.Entries.FirstOrDefault(record => record.Path.Equals(target, StringComparison.OrdinalIgnoreCase));
                if (backup != null && backup.FileKey != fileKey) throw new IOException("原路径已被另一对象占用，恢复前请确认");
                if (!iniCache.TryGetValue(iniPath, out var ini)) iniCache[iniPath] = ini = new IniDocument(IniDocument.Read(iniPath));
                if (backup != null && !SameValue(ini.Get(section, key), backup.Installed) && !SameValue(ini.Get(section, key), backup.Before))
                    throw new IOException("此显示名已被其他程序修改，未覆盖该设置");
                string resource = ShellNative.Resource(label);
                string installed = "@" + resource + ",-1";
                if (backup != null && SameValue(backup.Installed, installed) && SameValue(ini.Get(section, key), installed) &&
                    (File.GetAttributes(host) & (FileAttributes.ReadOnly | FileAttributes.System)) != 0)
                {
                    string shown = ShellNative.DisplayName(target);
                    if (LabelMatches(shown, label, extension, folder))
                    {
                        results.Add(new { path = target, status = "applied", displayName = shown, message = "已验证显示名无变化" });
                        continue;
                    }
                }
                if (!journal.Hosts.ContainsKey(host))
                    journal.Hosts.Add(host, new HostBackup { Directory = host, FileKey = ShellNative.FileKey(host),
                        OriginalIni = IniDocument.Read(iniPath), IniAttributes = File.Exists(iniPath) ? File.GetAttributes(iniPath) : null,
                        Attributes = File.GetAttributes(host) });
                if (backup == null)
                {
                    backup = new DisplayBackup { Id = id, Path = target, FileKey = fileKey, Host = host,
                        Section = section, Key = key, Before = ini.Get(section, key),
                        PreviousDisplayName = ShellNative.DisplayName(target) };
                    journal.Entries.Add(backup);
                }
                backup.Installed = installed;
                backup.DisplayLabel = folder ? label : label + extension;
                jobs.Add(new ApplyJob { Target = target, Label = label, Extension = extension, Folder = folder,
                    Host = host, FileKey = fileKey, Resource = resource, NeedsUnicode = (key + resource).Any(ch => ch > 127) });
            }
            catch (Exception ex) { AppPaths.Log("plan " + target + ": " + ex); results.Add(new { path = target, status = "failed", message = ex.Message }); }
        }
        // Write-ahead recovery data must exist before touching any Shell metadata.
        if (jobs.Count > 0) Save();
        // Phase 2 applies to Shell; the System attribute is set once per host.
        var prepared = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var unicode = new HashSet<string>(jobs.Where(job => job.NeedsUnicode).Select(job => job.Host), StringComparer.OrdinalIgnoreCase);
        foreach (var job in jobs)
        {
            try
            {
                if (ShellNative.FileKey(job.Target) != job.FileKey) throw new IOException("应用前目标身份已改变，未修改新对象的显示名");
                if (!prepared.Contains(job.Host))
                {
                    if ((File.GetAttributes(job.Host) & FileAttributes.System) == 0)
                        ShellNative.MakeSystemFolder(job.Host);
                    // Shell writes to the current profile encoding. A Unicode INI keeps non-ASCII keys intact.
                    if (unicode.Contains(job.Host)) IniDocument.EnsureUnicode(Path.Combine(job.Host, "desktop.ini"));
                    prepared.Add(job.Host);
                }
                Marshal.ThrowExceptionForHR(ShellNative.SHSetLocalizedName(job.Target, job.Resource, 1));
                ShellNative.Notify(job.Target);
                string actual = ShellNative.DisplayName(job.Target);
                if (!LabelMatches(actual, job.Label, job.Extension, job.Folder)) throw new IOException("Shell 名称回读不一致: " + actual);
                results.Add(new { path = job.Target, status = "applied", displayName = actual,
                    message = "Shell 名称已回读；条目更新通知已发送" });
            }
            catch (Exception ex) { AppPaths.Log("apply " + job.Target + ": " + ex); results.Add(new { path = job.Target, status = "failed", message = ex.Message }); }
        }
        return new { active = journal.Entries.Count, items = results };
    }

    private static bool LabelMatches(string actual, string label, string extension, bool folder) =>
        actual == label || !folder && actual == label + extension;

    internal static string SavedLabel(JsonElement entry, string? language)
    {
        bool hasTitles = entry.TryGetProperty("titles", out var titles) && titles.ValueKind == JsonValueKind.Object;
        if (language != null && hasTitles && titles.TryGetProperty(language, out var title) &&
            title.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(title.GetString())) return title.GetString()!;
        if (entry.TryGetProperty("signature", out var signature) && signature.ValueKind == JsonValueKind.String &&
            !string.IsNullOrWhiteSpace(signature.GetString())) return signature.GetString()!;
        return hasTitles ? titles.EnumerateObject().Where(item => item.Value.ValueKind == JsonValueKind.String)
            .Select(item => item.Value.GetString()).FirstOrDefault(name => !string.IsNullOrWhiteSpace(name)) ?? "" : "";
    }

    internal static bool MatchesSavedLabel(JsonElement entry, string? language, string shown)
    {
        string target = entry.GetProperty("path").GetString()!;
        bool folder = Directory.Exists(target);
        string extension = folder ? "" : Path.GetExtension(target);
        string label = SavedLabel(entry, language);
        if (extension.Length > 0 && label.EndsWith(extension, StringComparison.OrdinalIgnoreCase)) label = label[..^extension.Length];
        return LabelMatches(shown, label, extension, folder);
    }

    internal object Restore(string? directory = null)
    {
        var errors = new List<object>();
        if (directory == null)
        {
            LegacyErrors = LegacyRecovery.Restore();
            foreach (string message in LegacyErrors)
                errors.Add(new { path = Path.Combine(AppPaths.Data, "labels.json"), message });
        }
        var selected = journal.Entries.Where(entry => directory == null ||
            Path.GetDirectoryName(entry.Path)?.Equals(directory, StringComparison.OrdinalIgnoreCase) == true).ToArray();
        var groups = selected.GroupBy(entry => entry.Host, StringComparer.OrdinalIgnoreCase).ToArray();
        foreach (var group in groups)
        {
            if (!journal.Hosts.TryGetValue(group.Key, out var host)) { errors.Add(new { path = group.Key, message = "缺少恢复目录记录" }); continue; }
            try
            {
                if (!Directory.Exists(host.Directory))
                    throw new IOException("无法确认原目录的位置。请将目录移回原路径后重试，恢复记录和资源已保留。");
                if (ShellNative.FileKey(host.Directory) != host.FileKey)
                    throw new IOException("恢复目录已移动或身份已改变；保留恢复记录，待重新绑定");
                string file = System.IO.Path.Combine(host.Directory, "desktop.ini");
                var ini = new IniDocument(IniDocument.Read(file));
                var restored = new List<DisplayBackup>();
                foreach (var entry in group)
                {
                    string? current = ini.Get(entry.Section, entry.Key);
                    if (!SameValue(current, entry.Installed) && !SameValue(current, entry.Before))
                    { errors.Add(new { path = entry.Path, message = "其他程序修改了显示名，保留当前设置和恢复记录" }); continue; }
                    if (SameValue(current, entry.Installed) && !SameValue(current, entry.Before) &&
                        (File.Exists(entry.Path) || Directory.Exists(entry.Path)) && ShellNative.FileKey(entry.Path) == entry.FileKey)
                        Marshal.ThrowExceptionForHR(ShellNative.SHRemoveLocalizedName(entry.Path));
                    restored.Add(entry);
                }
                ini = new IniDocument(IniDocument.Read(file));
                foreach (var entry in restored) ini.Set(entry.Section, entry.Key, entry.Before);
                bool exact = ini.Canonical() == new IniDocument(host.OriginalIni).Canonical();
                byte[]? bytes = exact ? host.OriginalIni : ini.Bytes();
                byte[]? currentBytes = IniDocument.Read(file);
                if (!(bytes == null ? currentBytes == null : currentBytes != null && bytes.AsSpan().SequenceEqual(currentBytes)))
                    IniDocument.Write(file, bytes, exact ? host.IniAttributes : null);
                foreach (var entry in restored) ShellNative.Notify(entry.Path);
                var verified = new List<DisplayBackup>();
                foreach (var entry in restored)
                {
                    if (!File.Exists(entry.Path) && !Directory.Exists(entry.Path) || entry.PreviousDisplayName == null)
                    { verified.Add(entry); continue; }
                    string visible = ShellNative.DisplayName(entry.Path);
                    if (visible == entry.PreviousDisplayName) verified.Add(entry);
                    else errors.Add(new { path = entry.Path, message = "恢复通知后 Shell 名称仍不匹配，保留恢复记录: " + visible });
                }
                foreach (var entry in verified) journal.Entries.Remove(entry);
                if (!journal.Entries.Any(entry => entry.Host.Equals(group.Key, StringComparison.OrdinalIgnoreCase)))
                {
                    var current = File.GetAttributes(host.Directory);
                    const FileAttributes ownedBits = FileAttributes.ReadOnly | FileAttributes.System;
                    File.SetAttributes(host.Directory, (current & ~ownedBits) | (host.Attributes & ownedBits));
                    journal.Hosts.Remove(group.Key);
                }
                Save();
            }
            catch (Exception ex) { AppPaths.Log("restore: " + ex); errors.Add(new { path = group.Key, message = ex.Message }); }
        }
        bool scopeRestored = directory == null || !journal.Entries.Any(entry =>
            Path.GetDirectoryName(entry.Path)?.Equals(directory, StringComparison.OrdinalIgnoreCase) == true);
        bool success = errors.Count == 0 && scopeRestored;
        if (success && journal.Entries.Count == 0) CollectUnusedResources();
        return new { remaining = journal.Entries.Count, errors, success };
    }

    private static string? ResourcePath(string? installed)
    {
        if (string.IsNullOrWhiteSpace(installed) || !installed.StartsWith('@')) return null;
        int comma = installed.LastIndexOf(',');
        return comma < 2 ? null : ShellNative.LongPath(installed[1..comma].Trim().Trim('"'));
    }

    private void CollectUnusedResources()
    {
        try
        {
            var root = Path.Combine(AppPaths.Data, "resources");
            if (!Directory.Exists(root)) return;
            var referenced = new HashSet<string>(journal.Entries
                .Select(entry => ResourcePath(entry.Installed))
                .Where(path => path != null)
                .Select(path => path!), StringComparer.OrdinalIgnoreCase);
            foreach (var file in Directory.GetFiles(root, "*.dll"))
            {
                if (referenced.Contains(file)) continue;
                try { File.Delete(file); }
                catch (Exception ex) { AppPaths.Log("resource cleanup " + file + ": " + ex.Message); }
            }
        }
        catch (Exception ex) { AppPaths.Log("resource cleanup: " + ex.Message); }
    }

    internal void FollowMoves(JsonElement[] entries)
    {
        foreach (var record in journal.Entries.ToArray())
        {
            var match = entries.FirstOrDefault(entry => entry.TryGetProperty("id", out var id) && id.GetString() == record.Id);
            if (match.ValueKind == JsonValueKind.Undefined || match.GetProperty("pathState").GetString() != "valid") continue;
            string target = match.GetProperty("path").GetString()!;
            if (target.Equals(record.Path, StringComparison.OrdinalIgnoreCase)) continue;
            if (ShellNative.FileKey(target) != record.FileKey) continue;
            if (record.Section == ".ShellClassInfo")
            {
                var host = journal.Hosts[record.Host];
                journal.Hosts.Remove(record.Host);
                record.Host = target; host.Directory = target;
                journal.Hosts.Add(target, host);
            }
            else
            {
                var host = journal.Hosts[record.Host];
                string file = System.IO.Path.Combine(host.Directory, "desktop.ini");
                var ini = new IniDocument(IniDocument.Read(file));
                if (ini.Get(record.Section, record.Key) != record.Installed) continue;
                ini.Set(record.Section, record.Key, record.Before);
                bool exact = ini.Canonical() == new IniDocument(host.OriginalIni).Canonical();
                IniDocument.Write(file, exact ? host.OriginalIni : ini.Bytes(), exact ? host.IniAttributes : null);
                journal.Entries.Remove(record);
                if (!journal.Entries.Any(entry => entry.Host.Equals(record.Host, StringComparison.OrdinalIgnoreCase)))
                {
                    const FileAttributes owned = FileAttributes.ReadOnly | FileAttributes.System;
                    File.SetAttributes(host.Directory, (File.GetAttributes(host.Directory) & ~owned) | (host.Attributes & owned));
                    journal.Hosts.Remove(record.Host);
                }
                ShellNative.Notify(target);
                continue;
            }
            record.Path = target;
        }
        Save();
    }
}
