using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Collections.Concurrent;
using Microsoft.Win32;

namespace SemantiPath;

internal sealed record AppliedSignature(string Id, string? Language, string DisplayName);

internal sealed class Preferences
{
    public string? Lang { get; set; } = "zh";
    public bool DisplayOn { get; set; }
    public string UiLanguage { get; set; } = "zh";
    public string UiTheme { get; set; } = "game";
    public bool ReduceMotion { get; set; }
    public List<string> DisplayIds { get; set; } = [];
    public string? LastDirectory { get; set; }
    public List<string> ActiveDirectories { get; set; } = [];
    public Dictionary<string, AppliedSignature> ResumeDisplay { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    [JsonExtensionData] public Dictionary<string, JsonElement>? Extra { get; set; }
}

internal sealed class Controller : IDisposable
{
    private readonly CoreWorker worker = new();
    private readonly DisplayManager display = new();
    private readonly ShellThread shell = new();
    private readonly SemaphoreSlim queue = new(1);
    private readonly CancellationTokenSource stopping = new();
    private readonly Dictionary<string, FileSystemWatcher> watchers = new(StringComparer.OrdinalIgnoreCase);
    private readonly System.Threading.Timer rescan;
    private int refreshPending;
    private int pendingMoves;
    private long changeSequence;
    private readonly ConcurrentDictionary<string, long> dirtyManifests = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, (long Modified, long Length)> knownManifests = new(StringComparer.OrdinalIgnoreCase);
    private bool watchInitialized;
    private readonly Dictionary<string, JsonElement> displayResults = new(StringComparer.OrdinalIgnoreCase);
    private string desiredState = "off";
    private string actualState = "restored";
    internal readonly Preferences Settings;
    internal Task Initialization { get; }
    internal bool Enabled { get; private set; }
    internal bool QuitRequested { get; private set; }
    internal bool ShuttingDown { get; private set; }
    internal string? StartupError { get; private set; }
    /// <summary>Last background refresh failure. Reported but never blocks applying display names.</summary>
    internal string? RefreshError { get; private set; }
    internal event Action? Changed;
    internal event Action<string?>? ShowRequested;
    internal event Action? ExitRequested;

    internal Controller()
    {
        Settings = AppPaths.Load(Path.Combine(AppPaths.Data, "tray.json"), () => new Preferences());
        rescan = new System.Threading.Timer(_ => _ = BackgroundRefresh(), null, Timeout.Infinite, Timeout.Infinite);
        Initialization = Task.Run(Initialize);
    }

    private async Task Initialize()
    {
        // Recover interrupted writes before the main window can resume confirmed signatures.
        desiredState = "off";
        bool migrate = Settings.DisplayOn || Settings.ActiveDirectories.Count > 0;
        Settings.DisplayOn = false;
        Settings.ActiveDirectories.Clear();
        if (display.Active.Count > 0)
        {
            try
            {
                await worker.Call("sync", new { write = true });
                var snapshot = await worker.Call("snapshot");
                await shell.Run(() => { display.FollowMoves(Entries(snapshot)); return true; });
            }
            catch (Exception ex) { AppPaths.Log("startup move reconciliation: " + ex.Message); }
        }
        if (display.Active.Count > 0 || File.Exists(Path.Combine(AppPaths.Data, "labels.json")))
        {
            var restored = JsonSerializer.SerializeToElement(await Visual(() => display.Restore(), display.Active.Select(x => x.Path)));
            if (!restored.GetProperty("success").GetBoolean())
            { StartupError = "有显示名尚未恢复，请打开恢复记录。"; actualState = "failed"; }
        }
        if (migrate) SaveSettings();
    }

    internal void StartEndpoint()
    {
        _ = Serve();
        AppPaths.WriteJson(Path.Combine(AppPaths.Data, "endpoint.json"), new { pipe = AppPaths.Pipe, pid = Environment.ProcessId });
    }

    private static JsonElement[] Entries(JsonElement snapshot) => snapshot.GetProperty("entries").EnumerateArray().Select(x => x.Clone()).ToArray();
    private static bool IsDirectChild(string path, string directory) =>
        string.Equals(Path.GetDirectoryName(path), directory, StringComparison.OrdinalIgnoreCase);
    private object Status() => new { enabled = Enabled, count = display.Active.Count, language = Settings.Lang,
        recovery = display.Active.ToArray(), startupError = StartupError, refreshError = RefreshError,
        legacyRecoveryErrors = display.LegacyErrors.ToArray(), display = new { items = displayResults.Values.ToArray() },
        desiredState, actualState, activeDirectories = Settings.ActiveDirectories.ToArray(),
        activeDirectory = Settings.LastDirectory, workerPid = worker.ProcessId, shuttingDown = ShuttingDown };
    private JsonElement[] DisplayEntries(JsonElement snapshot)
    {
        var ids = Settings.DisplayIds.ToHashSet(StringComparer.Ordinal);
        return Entries(snapshot).Where(entry => entry.TryGetProperty("id", out var id) && ids.Contains(id.GetString() ?? "")).ToArray();
    }
    private async Task<object> ApplyEntries(JsonElement[] entries, string? language)
    {
        if (StartupError != null || display.LegacyErrors.Count > 0)
            throw new IOException("请先处理恢复错误: " + (StartupError ?? display.LegacyErrors[0]));
        desiredState = "on";
        actualState = "applying";
        try
        {
            object result = await Visual(() => { display.FollowMoves(entries); return display.Apply(entries, language); },
                entries.Select(x => x.GetProperty("path").GetString()!));
            var ids = entries.ToDictionary(entry => entry.GetProperty("path").GetString()!, entry => entry.GetProperty("id").GetString()!);
            bool failed = false;
            foreach (var item in JsonSerializer.SerializeToElement(result).GetProperty("items").EnumerateArray())
            {
                var record = System.Text.Json.Nodes.JsonNode.Parse(item.GetRawText())!.AsObject();
                record["language"] = language;
                string path = item.GetProperty("path").GetString()!;
                displayResults[path] = JsonSerializer.SerializeToElement(record);
                if (item.GetProperty("status").GetString() == "applied")
                    Settings.ResumeDisplay[path] = new(ids[path], language, item.GetProperty("displayName").GetString()!);
                failed |= item.GetProperty("status").GetString() == "failed";
            }
            Enabled = display.Active.Count > 0;
            Settings.ActiveDirectories = display.Active.Select(item => Path.GetDirectoryName(item.Path)!)
                .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            actualState = failed ? "failed" : Enabled ? "applied" : "restored";
            SaveSettings();
            return result;
        }
        catch { actualState = "failed"; throw; }
    }

    // Bounded, awaited layout preservation. Nothing continues moving icons after
    // an operation completes or after the next operation/exit starts.
    private async Task<object> Visual(Func<object> operation, IEnumerable<string> paths)
    {
        string desktop = ShellNative.DesktopPath();
        bool touchesDesktop = paths.Any(path => string.Equals(Path.GetDirectoryName(path), desktop, StringComparison.OrdinalIgnoreCase));
        var layout = touchesDesktop ? await shell.Run(DesktopLayout.Capture) : null;
        object result;
        bool membershipChanged = false;
        bool autoArrangeControlled = false;
        try { result = await shell.Run(operation); }
        finally
        {
            if (layout != null)
            {
                await Task.Delay(60);
                var restored = await shell.Run(() => DesktopLayout.Restore(layout));
                if (restored.MembershipChanged)
                {
                    AppPaths.Log("layout: desktop membership changed; preserved current layout instead of replaying stale coordinates");
                    membershipChanged = true;
                }
                else if (restored.AutoArrangeControlled)
                {
                    AppPaths.Log("layout: auto-arrange controls icon positions; kept the user's setting, icons re-sorted by label (no files moved)");
                    autoArrangeControlled = true;
                }
                else if (restored.Corrected > 0) AppPaths.Log("layout: corrected " + restored.Corrected + " stable Shell identities");
            }
        }
        if (membershipChanged || autoArrangeControlled)
        {
            var response = JsonSerializer.SerializeToNode(result)!.AsObject();
            response["layoutWarning"] = autoArrangeControlled
                ? "桌面开启了自动排列，显示名变化后图标按名称重新排序；这是 Windows 行为，文件未移动，自动排列设置未改动。"
                : "桌面条目、网格或交互状态发生变化，已保留当前布局，未强制套用旧坐标。";
            return JsonSerializer.SerializeToElement(response);
        }
        return result;
    }

    internal Task<object> Call(string method, JsonElement args) => Call(method, args, local: false);

    private async Task<object> Call(string method, JsonElement args, bool local)
    {
        // The window can appear before recovery finishes. Work remains gated on recovery.
        if (method != "show") await Initialization;
        await queue.WaitAsync();
        try
        {
            if (ShuttingDown && method is not ("status" or "shutdown"))
                throw new IOException("SemantiPath 正在退出，未重新启用桌面显示。");
            object result;
            switch (method)
            {
                case "show":
                    ShowRequested?.Invoke(args.TryGetProperty("path", out var path) ? path.GetString() : null);
                    result = new { ok = true }; break;
                case "status":
                    result = Status(); break;
                case "resumeDisplay" when local:
                    var failures = new List<string>();
                    result = new { failures };
                    if (StartupError != null || display.LegacyErrors.Count > 0 || Settings.ResumeDisplay.Count == 0) break;
                    var activePaths = display.Active.Select(item => item.Path).ToHashSet(StringComparer.OrdinalIgnoreCase);
                    var saved = Settings.ResumeDisplay.Where(item => !activePaths.Contains(item.Key)).ToArray();
                    foreach (var savedFolder in saved.GroupBy(item => Path.GetDirectoryName(item.Key), StringComparer.OrdinalIgnoreCase))
                    {
                        if (!Directory.Exists(savedFolder.Key)) continue;
                        var listing = await worker.Call("browse", new { dir = savedFolder.Key });
                        var plans = savedFolder.ToDictionary(item => item.Key, item => item.Value, StringComparer.OrdinalIgnoreCase);
                        foreach (var group in Entries(listing).Where(entry =>
                            entry.GetProperty("pathState").GetString() == "valid" &&
                            plans.TryGetValue(entry.GetProperty("path").GetString()!, out var plan) &&
                            entry.GetProperty("id").GetString() == plan.Id &&
                            DisplayManager.MatchesSavedLabel(entry, plan.Language, plan.DisplayName))
                            .GroupBy(entry => plans[entry.GetProperty("path").GetString()!].Language))
                        {
                            var resumed = JsonSerializer.SerializeToElement(await ApplyEntries(group.ToArray(), group.Key));
                            failures.AddRange(resumed.GetProperty("items").EnumerateArray()
                                .Where(item => item.GetProperty("status").GetString() == "failed")
                                .Select(item => item.GetProperty("path").GetString()! + " · " + item.GetProperty("message").GetString()));
                        }
                    }
                    break;
                case "workspace" when local:
                    var workspace = await worker.Call("browse", args);
                    foreach (var entry in workspace.GetProperty("entries").EnumerateArray()) UpdateDisplayState(entry);
                    Watch(workspace, !watchInitialized);
                    string folder = workspace.GetProperty("dir").GetString()!;
                    if (args.TryGetProperty("visit", out var visit) && visit.ValueKind == JsonValueKind.True &&
                        !string.Equals(Settings.LastDirectory, folder, StringComparison.OrdinalIgnoreCase))
                    {
                        Settings.LastDirectory = folder;
                        SaveSettings();
                    }
                    result = new { dir = folder, entries = workspace.GetProperty("entries"), roots = workspace.GetProperty("roots"),
                        folder = workspace.GetProperty("folder"), folderError = workspace.GetProperty("folderError"), state = Status() };
                    break;
                case "on":
                    desiredState = "on";                    result = await ApplyEntries(DisplayEntries(await worker.Call("snapshot")), Settings.Lang);
                    Settings.DisplayOn = false;
                    Settings.ActiveDirectories.Clear();
                    SaveSettings(); break;
                case "off": case "restore":
                    desiredState = "off";                    Enabled = false;
                    actualState = "restoring";
                    Settings.ResumeDisplay.Clear();
                    Settings.ActiveDirectories.Clear();
                    Settings.DisplayOn = false; SaveSettings();
                    try
                    {
                        result = await Visual(() => display.Restore(), display.Active.Select(x => x.Path));
                        displayResults.Clear();
                        if (JsonSerializer.SerializeToElement(result).GetProperty("success").GetBoolean()) { StartupError = null; actualState = "restored"; }
                        else { StartupError = "有显示名尚未恢复，请打开恢复记录。"; actualState = "failed"; }
                    }
                    catch (Exception ex) { StartupError = ex.Message; actualState = "failed"; throw; }
                    break;
                case "applyFolder":
                    {
                        string directory = Path.GetFullPath(args.GetProperty("dir").GetString()!);
                        if (!Directory.Exists(directory)) throw new DirectoryNotFoundException(directory);
                        desiredState = "on";                        var listing = await worker.Call("browse", new { dir = directory });
                        var candidates = listing.GetProperty("entries").EnumerateArray()
                            .Where(entry => entry.GetProperty("pathState").GetString() == "valid" &&
                                entry.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String)
                            .Select(x => x.Clone()).ToArray();
                        JsonElement[] folderEntries = candidates;
                        if (args.TryGetProperty("ids", out var requested) && requested.ValueKind == JsonValueKind.Array)
                        {
                            var ids = requested.EnumerateArray().Select(item => item.GetString() ?? "").ToHashSet(StringComparer.Ordinal);
                            var matched = candidates.Where(entry => ids.Contains(entry.GetProperty("id").GetString()!)).ToArray();
                            if (matched.Length != ids.Count) throw new IOException("应用范围包含不属于当前文件夹直接子项的对象。");
                            folderEntries = matched;
                        }
                        if (folderEntries.Length == 0) throw new IOException("当前文件夹没有已签名且身份有效的直接子项。");
                        if (!args.TryGetProperty("rememberDirectory", out var rememberDirectory) || rememberDirectory.ValueKind != JsonValueKind.False)
                            Settings.LastDirectory = directory;
                        string? folderLanguage = args.TryGetProperty("lang", out var requestedLanguage) ?
                            requestedLanguage.GetString() : Settings.Lang;
                        result = await ApplyEntries(folderEntries, folderLanguage);
                        break;
                    }
                case "restoreFolder":
                    {
                        string directory = Path.GetFullPath(args.GetProperty("dir").GetString()!);
                        desiredState = "off";                        foreach (var item in Settings.ResumeDisplay.Keys.Where(path => IsDirectChild(path, directory)).ToArray())
                            Settings.ResumeDisplay.Remove(item);
                        SaveSettings();
                        result = await Visual(() => display.Restore(directory), display.Active
                            .Where(entry => IsDirectChild(entry.Path, directory)).Select(x => x.Path));
                        foreach (string item in displayResults.Keys.Where(path => IsDirectChild(path, directory)).ToArray())
                            displayResults.Remove(item);
                        if (JsonSerializer.SerializeToElement(result).GetProperty("success").GetBoolean())
                        {
                            Settings.ActiveDirectories.RemoveAll(item => item.Equals(directory, StringComparison.OrdinalIgnoreCase));
                            Enabled = display.Active.Count > 0;
                            desiredState = Enabled ? "on" : "off";
                            actualState = Enabled ? "applied" : "restored";
                            SaveSettings();
                            StartupError = null;
                        }
                        else actualState = "failed";
                        break;
                    }
                case "language":
                    string? language = args.TryGetProperty("lang", out var value) && value.ValueKind != JsonValueKind.Null ? value.GetString() : null;
                    if (Settings.Lang == language) { result = new { ok = true, unchanged = true }; break; }
                    Settings.Lang = language; SaveSettings();
                    var active = display.Active.ToDictionary(item => item.Path, item => item.Id, StringComparer.OrdinalIgnoreCase);
                    if (!Enabled || desiredState != "on" || active.Count == 0) { result = new { ok = true }; break; }
                    var applied = Entries(await worker.Call("snapshot")).Where(entry =>
                        active.TryGetValue(entry.GetProperty("path").GetString()!, out var id) &&
                        entry.GetProperty("id").GetString() == id && entry.GetProperty("pathState").GetString() == "valid").ToArray();
                    result = await ApplyEntries(applied, language); break;
                case "autostart":
                    bool enable = args.GetProperty("enabled").GetBoolean();
                    using (var key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run"))
                    {
                        if (enable) key.SetValue("SemantiPath", "\"" + Path.Combine(AppPaths.Base, "SemantiPath.exe") + "\" --background");
                        else key.DeleteValue("SemantiPath", false);
                    }
                    result = new { enabled = enable }; break;
                case "shutdown":
                    if (args.TryGetProperty("forgetDisplay", out var forget) && forget.ValueKind == JsonValueKind.True)
                    { Settings.ResumeDisplay.Clear(); SaveSettings(); }
                    ShuttingDown = true; desiredState = "off"; Enabled = false; actualState = "restoring"; PauseWatching();
                    try
                    {
                        result = await Visual(() => display.Restore(), display.Active.Select(x => x.Path));
                        QuitRequested = JsonSerializer.SerializeToElement(result).GetProperty("success").GetBoolean();
                        ShuttingDown = QuitRequested;
                        if (!QuitRequested) { StartupError = "仍有显示名未恢复，请查看恢复记录；程序没有强制退出。"; actualState = "failed"; }
                        else actualState = "restored";
                    }
                    catch { ShuttingDown = false; throw; }
                    displayResults.Clear(); break;
                default:
                    if (!local && method == "propose" && args.TryGetProperty("includeContentPaths", out _))
                        throw new IOException("正文预览只能从 SemantiPath 界面打开。");
                    if (!new[] { "find", "resolve", "route", "plan", "describe", "preflight", "verify", "list", "browse", "context", "capabilities", "probe", "adapt", "adaptApply", "snapshot", "sign", "propose", "init", "sync", "rebind", "scan", "bulkSign",
                        "hosts", "hostStatuses", "hostPreview", "hostInstall", "hostRemove", "hostConfigFormat", "hostInstructionStatus", "hostInstructionPreview", "doctor", "activity", "activityClear" }.Contains(method) &&
                        !(local && method is ("candidatePreview" or "candidateImport")))
                        throw new IOException("Unknown controller method: " + method);
                    if (method == "rebind")
                    {
                        var restore = await Visual(() => display.Restore(), display.Active.Select(x => x.Path));
                        if (!JsonSerializer.SerializeToElement(restore).GetProperty("success").GetBoolean()) throw new IOException("重新绑定前必须先处理显示恢复错误");
                        Settings.ResumeDisplay.Clear();
                        SaveSettings();
                    }
                    if (method == "bulkSign" && !local && args.TryGetProperty("workspace", out _))
                        throw new IOException("此目录批量签名入口仅供 SemantiPath 界面使用。");
                    result = await worker.Call(method, args);
                    bool bulkWrote = method == "bulkSign" && args.TryGetProperty("write", out var bulkWrite) && bulkWrite.ValueKind == JsonValueKind.True;
                    if (method == "sign" && result is JsonElement signed)
                    {
                        string id = signed.GetProperty("id").GetString()!;
                        if (!Settings.DisplayIds.Contains(id)) Settings.DisplayIds.Add(id);
                        SaveSettings();
                    }
                    if (bulkWrote && result is JsonElement bulkResult && bulkResult.TryGetProperty("items", out var bulkItems))
                    {
                        bool changed = false;
                        foreach (var item in bulkItems.EnumerateArray())
                            if (item.ValueKind == JsonValueKind.Object && item.TryGetProperty("id", out var itemId) &&
                                itemId.ValueKind == JsonValueKind.String && itemId.GetString() is { Length: > 0 } id &&
                                !Settings.DisplayIds.Contains(id)) { Settings.DisplayIds.Add(id); changed = true; }
                        if (changed) SaveSettings();
                    }
                    bool wrote = method is "sign" or "init" or "rebind" or "candidateImport" || bulkWrote || (method is "sync" or "scan") && args.TryGetProperty("write", out var write) && write.ValueKind == JsonValueKind.True;
                    if (method == "browse")
                        Watch((JsonElement)result, !watchInitialized);
                    else if (wrote || method == "snapshot")
                    {
                        var snapshot = method == "snapshot" ? (JsonElement)result : await worker.Call("snapshot");
                        Watch(snapshot, wrote || !watchInitialized);
                        if (method == "sign")
                            result = new { saved = true, entry = result, displayStatus = "saved", shellStatus = UpdateDisplayState((JsonElement)result), display = (object?)null };
                    }
                    break;
            }
            if (!ShuttingDown && method is not ("status" or "show" or "workspace" or "browse" or "snapshot" or "list" or "find" or
                "resolve" or "route" or "plan" or "describe" or "preflight" or "verify" or "context" or "capabilities" or "probe" or "adapt" or "adaptApply" or "propose" or "hosts" or "hostStatuses" or "hostPreview" or
                "hostInstall" or "hostRemove" or "candidatePreview")) Changed?.Invoke();
            return result;
        }
        finally { queue.Release(); }
    }

    internal Task<object> Call(string method, object? args = null) => Call(method, JsonSerializer.SerializeToElement(args ?? new { }));
    internal Task<object> CallLocal(string method, object args) => Call(method, JsonSerializer.SerializeToElement(args), local: true);

    private string? UpdateDisplayState(JsonElement entry)
    {
        string path = entry.GetProperty("path").GetString()!;
        if (!displayResults.TryGetValue(path, out var applied)) return null;
        string? status = applied.GetProperty("status").GetString();
        if (status is not ("applied" or "pending") || !entry.TryGetProperty("signature", out _)) return status;
        string shown = applied.GetProperty("displayName").GetString()!;
        string? language = applied.GetProperty("language").GetString();
        string updated = DisplayManager.MatchesSavedLabel(entry, language, shown) ? "applied" : "pending";
        if (updated != status) displayResults[path] = JsonSerializer.SerializeToElement(new { path, status = updated, displayName = shown, language });
        return updated;
    }
    private void SaveSettings() => AppPaths.WriteJson(Path.Combine(AppPaths.Data, "tray.json"), Settings);

    internal void SaveUiPreferences(string theme, bool reduceMotion)
    {
        Settings.UiTheme = UiThemes.Normalize(theme);
        Settings.ReduceMotion = reduceMotion;
        SaveSettings();
    }

    private void PauseWatching()
    {
        Interlocked.Exchange(ref refreshPending, 0); rescan.Change(Timeout.Infinite, Timeout.Infinite);
        foreach (var watcher in watchers.Values) watcher.Dispose();
        watchers.Clear();
    }
    private static (long Modified, long Length) ManifestStamp(string path)
    {
        var file = new FileInfo(path);
        return file.Exists ? (file.LastWriteTimeUtc.Ticks, file.Length) : (-1, 0);
    }
    private void Watch(JsonElement snapshot, bool remember = true)
    {
        if (ShuttingDown) return;
        watchInitialized = true;
        var roots = snapshot.GetProperty("roots").EnumerateArray().Select(x => x.GetString()!).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (remember)
            foreach (string directory in roots.Concat(Entries(snapshot).Select(entry => entry.GetProperty("dir").GetString()!)).Distinct(StringComparer.OrdinalIgnoreCase))
            {
                string manifest = Path.Combine(directory, ".alias.json");
                knownManifests[manifest] = ManifestStamp(manifest);
            }
        foreach (string stale in watchers.Keys.Where(root => !roots.Contains(root)).ToArray()) { watchers[stale].Dispose(); watchers.Remove(stale); }
        foreach (string root in roots)
        {
            if (watchers.ContainsKey(root) || !Directory.Exists(root)) continue;
            try
            {
                var watcher = new FileSystemWatcher(root) { IncludeSubdirectories = true,
                    NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite, InternalBufferSize = 8192 };
                FileSystemEventHandler changed = (_, change) =>
                {
                    if (ShuttingDown || change.FullPath.StartsWith(AppPaths.Data + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) return;
                    string name = Path.GetFileName(change.FullPath);
                    if (name.Equals("desktop.ini", StringComparison.OrdinalIgnoreCase) || name.EndsWith(".tmp", StringComparison.OrdinalIgnoreCase) || name.EndsWith(".v0-backup", StringComparison.OrdinalIgnoreCase)) return;
                    if (change.ChangeType == WatcherChangeTypes.Changed && name != ".alias.json") return;
                    if (change.FullPath.Split(Path.DirectorySeparatorChar).Any(part => part is ".git" or "node_modules" or ".artifacts" or "bin" or "obj")) return;
                    if (name.Equals(".alias.json", StringComparison.OrdinalIgnoreCase)) dirtyManifests[change.FullPath] = Interlocked.Increment(ref changeSequence);
                    else Interlocked.Exchange(ref pendingMoves, 1);
                    Interlocked.Exchange(ref refreshPending, 1); rescan.Change(500, Timeout.Infinite);
                };
                watcher.Created += changed; watcher.Deleted += changed; watcher.Changed += changed;
                watcher.Renamed += (_, change) => changed(watcher, change);
                watcher.Error += (_, _) => { if (!ShuttingDown) { Interlocked.Exchange(ref pendingMoves, 1); Interlocked.Exchange(ref refreshPending, 1); rescan.Change(500, Timeout.Infinite); } };
                watcher.EnableRaisingEvents = true; watchers.Add(root, watcher);
            }
            catch (Exception ex) { AppPaths.Log("watch " + root + ": " + ex.Message); }
        }
    }
    private async Task BackgroundRefresh()
    {
        if (ShuttingDown || stopping.IsCancellationRequested || Interlocked.Exchange(ref refreshPending, 0) == 0) return;
        await queue.WaitAsync();
        var changed = dirtyManifests.ToArray();
        bool moved = Interlocked.Exchange(ref pendingMoves, 0) != 0;
        try
        {
            if (ShuttingDown) return;
            if (!moved && changed.All(entry => knownManifests.TryGetValue(entry.Key, out var stamp) && stamp == ManifestStamp(entry.Key)))
            {
                foreach (var entry in changed) ((ICollection<KeyValuePair<string, long>>)dirtyManifests).Remove(entry);
                return;
            }
            await worker.Call("sync", new { write = true, migrate = false });
            var snapshot = await worker.Call("snapshot");
            Watch(snapshot);
            foreach (var entry in changed) ((ICollection<KeyValuePair<string, long>>)dirtyManifests).Remove(entry);
            RefreshError = null;
            Changed?.Invoke();
        }
        catch (Exception ex)
        {
            if (ShuttingDown) return;
            // A transient refresh failure must not block applying display names, and the
            // observed changes must survive so the next pass retries them.
            foreach (var entry in changed) dirtyManifests[entry.Key] = entry.Value;
            if (moved) Interlocked.Exchange(ref pendingMoves, 1);
            RefreshError = ex.Message;
            AppPaths.Log("sync: " + ex.Message);
            Changed?.Invoke();
        }
        finally { queue.Release(); }
    }

    private async Task Serve()
    {
        while (!stopping.IsCancellationRequested)
        {
            var pipe = new NamedPipeServerStream(AppPaths.Pipe, PipeDirection.InOut, 16, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            try { await pipe.WaitForConnectionAsync(stopping.Token); _ = Guard(pipe); }
            catch (OperationCanceledException) { pipe.Dispose(); break; }
            catch (Exception ex)
            {
                pipe.Dispose();
                AppPaths.Log("pipe: " + ex.Message);
                // One bad connection must not take the IPC endpoint down for the rest
                // of the session: sp and every MCP client would silently lose it.
                try { await Task.Delay(200, stopping.Token); }
                catch (OperationCanceledException) { break; }
            }
        }
    }
    private async Task Guard(NamedPipeServerStream pipe)
    {
        try { await Handle(pipe); }
        catch (Exception ex)
        {
            AppPaths.Log("pipe handler: " + ex.Message);
            try { pipe.Dispose(); } catch { }
        }
    }
    private async Task Handle(NamedPipeServerStream pipe)
    {
        using (pipe)
        using (var reader = new StreamReader(pipe, new UTF8Encoding(false), false, 4096, true))
        using (var writer = new StreamWriter(pipe, new UTF8Encoding(false), 4096, true) { AutoFlush = true })
        {
            bool exit = false;
            try
            {
                string? line = await reader.ReadLineAsync(stopping.Token).AsTask().WaitAsync(TimeSpan.FromSeconds(10));
                if (line == null || line.Length > 1024 * 1024) throw new IOException("Invalid IPC request.");
                using var request = JsonDocument.Parse(line);
                string method = request.RootElement.GetProperty("method").GetString()!;
                var args = request.RootElement.TryGetProperty("params", out var parameters) ? parameters.Clone() : JsonSerializer.SerializeToElement(new { });
                object result = await Call(method, args);
                exit = method == "shutdown" && QuitRequested;
                await writer.WriteLineAsync(JsonSerializer.Serialize(new { result }));
            }
            catch (Exception ex) { try { await writer.WriteLineAsync(JsonSerializer.Serialize(new { error = new { message = ex.Message } })); } catch (IOException) { } }
            finally
            {
                if (exit) ExitRequested?.Invoke();
            }
        }
    }

    internal static async Task<JsonElement> Send(string method, object? args = null)
    {
        using var pipe = new NamedPipeClientStream(".", AppPaths.Pipe, PipeDirection.InOut, PipeOptions.Asynchronous);
        await pipe.ConnectAsync(5000);
        using var writer = new StreamWriter(pipe, new UTF8Encoding(false), 4096, true) { AutoFlush = true };
        using var reader = new StreamReader(pipe, new UTF8Encoding(false), false, 4096, true);
        await writer.WriteLineAsync(JsonSerializer.Serialize(new { method, @params = args ?? new { } }));
        using var response = JsonDocument.Parse((await reader.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(60)))!);
        if (response.RootElement.TryGetProperty("error", out var error)) throw new IOException(error.GetProperty("message").GetString());
        return response.RootElement.GetProperty("result").Clone();
    }

    public void Dispose()
    {
        ShuttingDown = true;
        stopping.Cancel(); PauseWatching(); rescan.Dispose();
        worker.Dispose(); shell.Dispose(); stopping.Dispose();
    }
}
