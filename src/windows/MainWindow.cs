using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Microsoft.Win32;
using static SemantiPath.WorkspaceTheme;
using static SemantiPath.WorkbenchPalette;

namespace SemantiPath;

internal sealed partial class MainWindow : Form
{
    private readonly Controller controller;
    private readonly NotifyIcon tray;
    private readonly TextBox search = new() { Width = 188 };
    private readonly FlowLayoutPanel editLanguages = WorkFlow();
    private readonly Button[] editTabs = new Button[3];
    private readonly Label editorDisplay = new() { Dock = DockStyle.Fill, AutoEllipsis = true };
    private readonly Label editorState = new() { Dock = DockStyle.Fill, AutoSize = true };
    private readonly TextBox label = new() { Dock = DockStyle.Fill, MaxLength = 120, AccessibleName = "Virtual name" };
    private readonly TextBox description = new() { Dock = DockStyle.Fill, MaxLength = 500, Multiline = true, AccessibleName = "Purpose" };
    private readonly TextBox purposeNote = new() { Dock = DockStyle.Fill, MaxLength = 200, AccessibleName = "Purpose note" };
    private readonly TextBox aliases = new() { Dock = DockStyle.Fill, AccessibleName = "Search aliases" };
    private readonly TextBox realPath = new() { Dock = DockStyle.Fill, ReadOnly = true, Multiline = true, Height = 65 };
    private readonly Label status = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft,
        Padding = new Padding(12, 0, 12, 0), AutoEllipsis = true };
    private readonly Label folderTitle = new() { AutoEllipsis = true, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft };
    private readonly Label editorTitle = new() { AutoEllipsis = true, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft };
    private readonly Label editorFeedback = new() { AutoSize = true, Dock = DockStyle.Fill };
    private readonly ToolTip hints = new();
    private readonly System.Windows.Forms.Timer refreshTimer = new() { Interval = 650 };
    private JsonElement[] entries = [];
    private JsonElement currentFolder;
    private string? currentFolderError;
    private string[] libraryRoots = [];
    private Dictionary<string, string> displayStates = new(StringComparer.OrdinalIgnoreCase);
    private Dictionary<string, string> currentTitles = [];
    private string? selectedPath;
    private string previousEditLanguage = "zh";
    private bool busy, loading, exiting, navigating, editing, loaded;
    private string? pendingPath;
    private string currentDirectory;
    private readonly string desktopDirectory;
    private readonly bool english;
    private readonly Stack<string> backHistory = new();
    private readonly Stack<string> forwardHistory = new();
    private readonly List<string> recentDirectories = [];
    private long viewGeneration;
    private Task<object>? resumeDisplay;
    private string T(string zh, string en) => english ? en : zh;
    internal event Action? UiPreferencesChanged;

    internal MainWindow(Controller controller, NotifyIcon tray)
    {
        this.controller = controller;
        this.tray = tray;
        UiThemes.Apply(controller.Settings.UiTheme, controller.Settings.ReduceMotion);
        english = controller.Settings.UiLanguage == "en";
        desktopDirectory = ShellNative.DesktopPath();
        currentDirectory = string.IsNullOrWhiteSpace(controller.Settings.LastDirectory) ? desktopDirectory : controller.Settings.LastDirectory;
        SuspendLayout();
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        Text = $"SemantiPath {typeof(MainWindow).Assembly.GetName().Version?.ToString(3)}";
        Size = new Size(1240, 784); MinimumSize = new Size(960, 640);
        StartPosition = FormStartPosition.CenterScreen; Font = new Font("Microsoft YaHei UI", 9.5f);
        BackColor = WorkCanvas; ForeColor = WorkInk; AllowDrop = true; KeyPreview = true; DoubleBuffered = true;
        Icon = LauncherIcon;
        HandleCreated += (_, _) => MatchCaption(this);
        Controls.Add(BuildWorkbench());
        Report(T("正在打开工作区…", "Opening workspace…"));
        previewLanguage = controller.Settings.Lang;
        UpdateLanguageMenu();
        label.TextChanged += (_, args) => { EditorChanged(label, args); if (!loading) UpdateEditorStack(); };
        description.TextChanged += EditorChanged;
        aliases.TextChanged += EditorChanged;
        search.TextChanged += (_, _) => { page = 0; Populate(); };
        controller.Changed += OnChanged;
        Load += (_, _) =>
        {
            Rectangle area = Screen.FromControl(this).WorkingArea;
            headingHeight.Height = LogicalToDeviceUnits(UiThemes.Current.Minimal ? 178 : 206);
            MinimumSize = new Size(Math.Min(LogicalToDeviceUnits(690), area.Width),
                Math.Min(LogicalToDeviceUnits(480), area.Height));
            Size = new Size(Math.Min(LogicalToDeviceUnits(1176), area.Width * 97 / 100),
                Math.Min(LogicalToDeviceUnits(764), area.Height * 96 / 100));
            Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2);
        };
        DpiChanged += (_, args) => headingHeight.Height = args.DeviceDpiNew * (UiThemes.Current.Minimal ? 178f : 206f) / 96f;
        refreshTimer.Tick += async (_, _) => { refreshTimer.Stop(); if (busy || navigating || !Visible) return; await Reload(); };
        KeyDown += async (_, args) =>
        {
            if (args.Control && args.KeyCode == Keys.L) await EnterLocation();
            else if (args.Control && args.KeyCode == Keys.F) { if (ReturnToWorkbench()) { search.Focus(); search.SelectAll(); } }
            else if (args.KeyCode == Keys.Escape && editorView.Visible) ReturnToWorkbench();
            else if (args.Control && args.KeyCode == Keys.S) await Save();
            else if (args.Alt && args.KeyCode == Keys.Left) await NavigateHistory(backHistory, forwardHistory);
            else if (args.Alt && args.KeyCode == Keys.Right) await NavigateHistory(forwardHistory, backHistory);
            else if (args.Alt && args.KeyCode == Keys.Up) await NavigateUp();
            else if (args.KeyCode == Keys.F5) await Reload();
            else return;
            args.SuppressKeyPress = true;
        };
        FormClosing += (_, args) =>
        {
            if (exiting) return;
            args.Cancel = true; Hide();
        };
        FormClosed += (_, _) => { controller.Changed -= OnChanged; refreshTimer.Dispose(); hints.Dispose(); places.Dispose(); };
        DragEnter += (_, args) => { if (args.Data?.GetDataPresent(DataFormats.FileDrop) == true) args.Effect = DragDropEffects.Copy; };
        DragDrop += async (_, args) =>
        {
            if (args.Data?.GetData(DataFormats.FileDrop) is not string[] { Length: > 0 } files) return;
            try { await SelectExternalPath(files[0]); } catch (Exception ex) { Report(ex.Message, true); }
        };
        UpdateNavigationButtons();
        SetEditorEnabled(false);
        AutoScaleDimensions = new SizeF(96, 96);
        ResumeLayout(false);
    }

    private void OnChanged()
    {
        if (IsHandleCreated && Visible && !controller.ShuttingDown)
            BeginInvoke(() =>
            {
                if (busy || navigating || IsDisposed) return;
                refreshTimer.Stop();
                refreshTimer.Start();
            });
    }
    internal async void ShowFor(string? target)
    {
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        try
        {
            bool firstShow = resumeDisplay == null;
            string? resumeError = null;
            try
            {
                var resumed = JsonSerializer.SerializeToElement(await (resumeDisplay ??= controller.CallLocal("resumeDisplay", new { })));
                var failures = resumed.GetProperty("failures");
                if (failures.GetArrayLength() > 0)
                    resumeError = string.Join("；", failures.EnumerateArray().Select(item => item.GetString()));
            }
            catch (Exception ex) { AppPaths.Log("resume display: " + ex.Message); resumeError = ex.Message; }
            if (IsDisposed || controller.ShuttingDown) return;
            if (!string.IsNullOrWhiteSpace(target))
            {
                if (Directory.Exists(target)) await NavigateTo(target);
                else await SelectExternalPath(target);
            }
            else if (!Directory.Exists(currentDirectory) && !SamePath(currentDirectory, desktopDirectory))
                await NavigateTo(desktopDirectory);
            else if (!busy && !navigating) await Reload();
            if (firstShow && resumeError != null)
                Report(T("部分虚拟签名未能自动同步：", "Could not resume some Windows names: ") + resumeError, true);
        }
        catch (Exception ex) { Report(ex.Message, true); }
        finally { _ = RefreshPairing(); }
    }
    internal void CloseForExit() { exiting = true; Close(); }

    private Task NavigateHistory(Stack<string> source, Stack<string> destination) =>
        source.TryPeek(out string? next) ? NavigateTo(next, previous => { source.Pop(); destination.Push(previous); }) : Task.CompletedTask;

    private Task NavigateUp() =>
        Directory.GetParent(currentDirectory)?.FullName is { } parent ? NavigateTo(parent) : Task.CompletedTask;

    private void UpdateNavigationButtons()
    {
        bool idle = !busy && !navigating;
        upFolder.Enabled = idle && Directory.GetParent(currentDirectory) != null;
        editFolder.Enabled = idle && (currentFolder.ValueKind == JsonValueKind.Object || currentFolderError != null);
        toggle.Enabled = idle && entries.Any(CanApply);
        restoreFolder.Enabled = idle && (controller.Settings.ActiveDirectories.Any(path => SamePath(path, currentDirectory)) ||
            displayStates.Any(item => SamePath(Path.GetDirectoryName(item.Key), currentDirectory) &&
                item.Value is "recovery" or "pending" or "applied" or "failed"));
    }

    private async Task NavigateTo(string target, Action<string>? commitHistory = null)
    {
            if (busy || navigating) return;
        try
        {
            string full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(target.Trim().Trim('"'), currentDirectory));
            bool changed = !SamePath(full, currentDirectory);
            if ((changed || pendingPath != null && !SamePath(pendingPath, selectedPath)) && !ConfirmLeaveEditor()) return;
            navigating = true;
            refreshTimer.Stop();
            UpdateNavigationButtons();
            SetEditorEnabled(selectedPath != null);
            Report(T("正在打开文件夹…", "Opening folder…"));
            string previous = currentDirectory;
            if (!await Reload(full, visit: true)) return;
            if (changed)
            {
                if (commitHistory != null) commitHistory(previous);
                else { backHistory.Push(previous); forwardHistory.Clear(); }
            }
        }
        catch (Exception ex) { Report(ex.Message, true); }
        finally
        {
            pendingPath = null;
            navigating = false;
            UpdateNavigationButtons();
            SetEditorEnabled(selectedPath != null);
            UpdateBatchButtons();
        }
    }

    private Control Editor()
    {
        var outer = WorkGrid();
        var back = Button(T("‹ 返回签名工作台", "‹ Back to workbench"), () => { ReturnToWorkbench(); return Task.CompletedTask; });
        back.AccessibleName = "Back to workbench";
        back.Anchor = AnchorStyles.Left;
        back.Margin = new Padding(0, 0, 0, 17);
        outer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        outer.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        outer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        outer.Controls.Add(back, 0, 0);

        var detail = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, Margin = Padding.Empty };
        detail.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 36));
        detail.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 64));
        var summary = WorkGrid();
        summary.Padding = new Padding(22, 17, 22, 14);
        summary.Paint += (_, e) =>
        {
            if (WorkbenchPalette.Minimal) return;
            int px = Math.Max(1, LogicalToDeviceUnits(1));
            int brick = LogicalToDeviceUnits(22), length = LogicalToDeviceUnits(48);
            using var line = new Pen(Color.FromArgb(WorkbenchPalette.GameArt ? 150 : 255, WorkbenchPalette.WorkMortar), px);
            int limit = Math.Min(summary.Height, LogicalToDeviceUnits(150));
            for (int y = 0; y < limit; y += brick)
            {
                e.Graphics.DrawLine(line, 0, y, summary.Width, y);
                for (int x = (y / brick % 2) * (length / 2); x < summary.Width; x += length)
                    e.Graphics.DrawLine(line, x, y, x, Math.Min(limit, y + brick));
            }
            int corner = LogicalToDeviceUnits(44);
            var triangle = new[] { new Point(summary.Width - corner, 0), new Point(summary.Width, 0),
                new Point(summary.Width, corner) };
            if (WorkbenchPalette.HasGradient)
            {
                using var accent = WorkbenchPalette.TriBrush(new Rectangle(summary.Width - corner * 2, 0, corner * 2, corner * 2), 45f);
                e.Graphics.FillPolygon(accent, triangle);
            }
            else
            {
                using var accent = new SolidBrush(WorkbenchPalette.WorkShard);
                e.Graphics.FillPolygon(accent, triangle);
            }
        };
        summary.Margin = new Padding(0, 0, 13, 0);
        summary.BackColor = WorkPanel;
        Border(summary, top: WorkCoral);
        detail.Controls.Add(Scrollable(summary, WorkPanel, new Padding(0, 0, 13, 0), WorkCoral), 0, 0);
        editorStack.Height = 71;
        editorStack.Width = 156;
        editorStack.Dock = DockStyle.None;
        editorStack.Anchor = AnchorStyles.Left;
        AddRow(summary, editorStack, 7);
        editorDisplay.Font = new Font(Font.FontFamily, 22f, FontStyle.Bold);
        editorDisplay.Height = 54;
        editorTitle.Font = new Font("Consolas", 11f);
        editorTitle.ForeColor = WorkMuted;
        editorTitle.Height = 27;
        AddRow(summary, editorDisplay);
        AddRow(summary, Field("真实文件名", "Real file name"), 3);
        AddRow(summary, editorTitle, 15);
        AddRow(summary, new Panel { Height = 1, BackColor = WorkLine, Dock = DockStyle.Top }, 14);
        AddRow(summary, Field("真实路径", "Real path"), 4);
        realPath.Font = new Font("Consolas", 10f);
        realPath.BackColor = WorkPanel; realPath.ForeColor = WorkInk; realPath.BorderStyle = BorderStyle.None;
        realPath.AccessibleName = "Real path";
        realPath.Height = 52;
        AddRow(summary, realPath, 8);
        var fileActions = WorkFlow();
        fileActions.WrapContents = true;
        fileActions.Controls.AddRange([
            Button(T("复制路径", "Copy path"), () =>
            {
                if (selectedPath != null) { Clipboard.SetText(selectedPath); EditorNote(T("已复制真实路径。", "Real path copied."), WorkMint); }
                return Task.CompletedTask;
            }),
            Button(T("定位文件", "Locate file"), () => OpenSelected(true))
        ]);
        AddRow(summary, fileActions, 10);
        AddRow(summary, editorState);

        var panel = WorkGrid();
        panel.Padding = new Padding(26, 19, 26, 12);
        panel.Margin = Padding.Empty;
        panel.BackColor = WorkPanel;
        detail.Controls.Add(Scrollable(panel, WorkPanel, new Padding(13, 0, 0, 0)), 1, 0);
        AddRow(panel, WorkLabel(T("编辑签名", "Edit signature"), 20, true), 12);
        var nameBar = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 2, Margin = Padding.Empty };
        nameBar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        nameBar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        nameBar.Controls.Add(Field("虚拟名称", "Virtual name"), 0, 0);
        editLanguages.Anchor = AnchorStyles.Right;
        editLanguages.Dock = DockStyle.None;
        editTabs[0] = Button("中文", () => SelectEditLanguage("zh"));
        editTabs[0].AccessibleName = "Edit zh";
        editTabs[1] = Button("English", () => SelectEditLanguage("en"));
        editTabs[1].AccessibleName = "Edit en";
        editTabs[2] = Button(T("自定义 ▾", "Custom ▾"), null);
        editTabs[2].AccessibleName = "Custom signature variants";
        editTabs[2].MinimumSize = new Size(116, 42);
        editTabs[0].MinimumSize = editTabs[1].MinimumSize = new Size(78, 42);
        var languages = WorkMenu(checkMargin: true);
        editTabs[2].Click += (_, _) =>
        {
            foreach (var old in languages.Items.Cast<ToolStripItem>().ToArray()) old.Dispose();
            languages.Items.Clear();
            AddMenuAction(languages, T("新增签名版本…", "Add signature variant…"), AddLanguage);
            foreach (string lang in currentTitles.Keys.Where(code => code is not ("zh" or "en")).Order())
            {
                var item = WorkMenuItem(lang, async (_, _) => await SelectEditLanguage(lang));
                item.Checked = lang == previousEditLanguage;
                languages.Items.Add(item);
            }
        };
        editTabs[2].Click += async (_, _) =>
        {
            if (languages.Items.Count == 1) { await Task.Yield(); await AddLanguage(); }
            else languages.Show(editTabs[2], new Point(0, editTabs[2].Height - 2));
        };
        editTabs[2].Disposed += (_, _) => languages.Dispose();
        editLanguages.Controls.AddRange(editTabs);
        nameBar.Controls.Add(editLanguages, 1, 0);
        AddRow(panel, nameBar, 3);
        label.PlaceholderText = T("例如：年度报告", "Example: Annual report");
        description.PlaceholderText = T("这个项目的用途", "What this item is for");
        aliases.PlaceholderText = T("总结，报告", "Summary, report");
        AddRow(panel, InputFrame(label, 44), 15);
        AddRow(panel, Field("用途说明", "Purpose"), 5);
        AddRow(panel, InputFrame(description, 60), 15);
        purposeNote.PlaceholderText = T("给 AI 的操作提示（可选，纯说明，不具强制力）", "Hint for the agent (optional, descriptive only)");
        AddRow(panel, Field("AI 提示", "Agent hint"), 5);
        AddRow(panel, InputFrame(purposeNote, 43), 15);
        AddRow(panel, Field("搜索别名", "Search aliases"), 5);
        AddRow(panel, InputFrame(aliases, 43), 18);
        hints.SetToolTip(aliases, T("使用逗号分隔多个别名", "Separate multiple aliases with commas"));

        var actions = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 2, Margin = Padding.Empty };
        actions.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        actions.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        var more = Button(T("更多 ▾", "More ▾"), null);
        more.AccessibleName = "Signature actions";
        more.Anchor = AnchorStyles.Left;
        more.MinimumSize = new Size(92, 40);
        var menu = WorkMenu();
        openItem = WorkMenuItem(T("打开文件", "Open file"), async (_, _) =>
        {
            await Task.Yield();
            try { await OpenOrBrowse(); } catch (Exception ex) { Report(ex.Message, true); }
        });
        menu.Items.Add(openItem);
        menu.Items.Add(WorkMenuSeparator());
        AddMenuAction(menu, T("准备 AI 签名素材…", "Prepare AI signature material…"), PrepareSignatureMaterial);
        menu.Items.Add(WorkMenuSeparator());
        AddMenuAction(menu, T("重新绑定…", "Rebind…"), Rebind);
        AttachMenu(more, menu);
        hints.SetToolTip(more, T("打开文件、准备 AI 签名素材、重新绑定当前项目", "Open the file, prepare AI signature material, or rebind this item"));
        save.Margin = Padding.Empty;
        actions.Controls.Add(more, 0, 0);
        applyItem = Button(T("应用此项目到 Windows", "Apply this item to Windows"), ApplySelectedItem, WorkMint);
        var signatureActions = WorkFlow();
        signatureActions.Controls.AddRange([applyItem, save]);
        actions.Controls.Add(signatureActions, 1, 0);
        AddRow(panel, actions);
        outer.Controls.Add(detail, 0, 1);

        var feedback = new Panel { Dock = DockStyle.Top, Height = 50, BackColor = WorkHeader,
            Padding = new Padding(16, 9, 12, 9), Margin = new Padding(0, 18, 0, 0) };
        editorFeedback.AutoSize = false;
        editorFeedback.AutoEllipsis = true;
        editorFeedback.TextAlign = ContentAlignment.MiddleLeft;
        feedback.Controls.Add(editorFeedback);
        Border(feedback);
        outer.Controls.Add(feedback, 0, 2);
        return outer;

        Label Field(string zh, string en)
        {
            var field = WorkLabel(T(zh, en), 9.5f, false);
            field.ForeColor = WorkMuted;
            return field;
        }
    }

    private static TableLayoutPanel WorkGrid() => new()
    {
        Dock = DockStyle.Fill, ColumnCount = 1, Margin = Padding.Empty,
    };

    private static void AddRow(TableLayoutPanel panel, Control control, int gap = 0)
    {
        control.Margin = new Padding(0, 0, 0, gap);
        panel.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        panel.Controls.Add(control, 0, panel.Controls.Count);
    }

    private static Panel Scrollable(TableLayoutPanel panel, Color fill, Padding margin, Color? top = null, bool frame = true)
    {
        var scroll = new Panel { Dock = DockStyle.Fill, BackColor = fill, Margin = margin, AutoScroll = true };
        WorkspaceTheme.DarkenScrollbars(scroll);
        panel.Dock = DockStyle.Top;
        panel.AutoSize = true;
        panel.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        scroll.Controls.Add(panel);
        if (frame) Border(scroll, top);
        return scroll;
    }

    private Task SelectEditLanguage(string next)
    {
        if (loading || busy || navigating || previousEditLanguage == next) return Task.CompletedTask;
        StoreTitle();
        previousEditLanguage = next;
        loading = true;
        label.Text = currentTitles.GetValueOrDefault(next, "");
        loading = false;
        UpdateEditorStack(animate: true);
        label.Focus();
        return Task.CompletedTask;
    }

    private static bool IsLanguageTag(string tag) =>
        tag.Length is > 0 and <= 35 && tag == tag.Trim() &&
        !tag.Any(char.IsControl) && !"<>:\"/\\|?*=".Any(tag.Contains) &&
        !tag.StartsWith('.') && !tag.EndsWith('.');

    private async Task AddLanguage()
    {
        if (selectedPath == null || busy || navigating) return;
        using var dialog = new Form { Text = T("新增签名版本", "Add signature variant"), ClientSize = new Size(492, 204),
            StartPosition = FormStartPosition.CenterParent, FormBorderStyle = FormBorderStyle.FixedDialog,
            Font = Font, Padding = new Padding(18) };
        var input = new TextBox { AccessibleName = "Signature variant label", MaxLength = 35 };
        var ok = new WorkButton { Text = T("添加", "Add"), AutoSize = true, DialogResult = DialogResult.OK };
        var cancel = new WorkButton { Text = T("取消", "Cancel"), AutoSize = true, DialogResult = DialogResult.Cancel };
        var buttons = WorkFlow();
        buttons.Dock = DockStyle.Bottom; buttons.FlowDirection = FlowDirection.RightToLeft;
        buttons.Controls.AddRange([ok, cancel]);
        var panel = WorkGrid();
        AddRow(panel, DialogHeading(dialog, T("新增签名版本", "Add signature variant"),
            T("语言或自定义标签，例如：粤语、yue、团队用名", "Language or custom label, e.g. yue, Cantonese, Team name")), 9);
        AddRow(panel, InputFrame(input, 46));
        dialog.Controls.Add(panel); dialog.Controls.Add(buttons);
        dialog.AcceptButton = ok;
        ThemeDialog(dialog, ok, cancel);
        input.BorderStyle = BorderStyle.None;
        dialog.ActiveControl = input;
        if (dialog.ShowDialog(this) != DialogResult.OK) return;
        string tag = input.Text.Trim().Normalize(NormalizationForm.FormC);
        if (!IsLanguageTag(tag))
        {
            EditorNote(T("签名版本标签无效。", "Invalid signature variant label."), WorkError);
            return;
        }
        if (currentTitles.ContainsKey(tag))
        {
            await SelectEditLanguage(tag);
            return;
        }
        StoreTitle();
        previousEditLanguage = tag;
        currentTitles[tag] = "";
        loading = true;
        label.Text = "";
        loading = false;
        UpdateEditorStack(animate: true);
        label.Focus();
        EditorNote(T("已添加签名版本，输入虚拟名称后保存。", "Variant added. Enter a virtual name, then save."), WorkMint);
    }

    private Task PrepareSignatureMaterial()
    {
        if (selectedPath == null) { Report(T("请先选择文件或文件夹。", "Select a file or folder first."), true); return Task.CompletedTask; }
        using var dialog = new MaterialPreviewDialog(controller, selectedPath);
        dialog.ShowDialog(this);
        return Task.CompletedTask;
    }

    private async Task ReviewSignatureCandidates()
    {
        using var dialog = new CandidateReviewDialog(controller);
        dialog.ShowDialog(this);
        if (dialog.ImportedCount == 0) return;
        await Reload();
        var message = T($"已保存 {dialog.ImportedCount} 项候选签名。", $"Saved {dialog.ImportedCount} signature candidates.");
        Report(message);
        if (editorView.Visible) EditorNote(message, WorkMint);
    }

    private Button Button(string text, Func<Task>? click, Color? fill = null)
    {
        var font = new Font(Font.FontFamily, 9.5f, FontStyle.Bold);
        var button = new WorkButton { Text = text, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, MinimumSize = new Size(64, 40),
            Padding = new Padding(12, 2, 12, 2), Margin = new Padding(0, 0, 8, 3), Accent = fill, Font = font };
        StyleWorkButton(button, fill);
        button.Disposed += (_, _) => font.Dispose();
        if (click != null)
            button.Click += async (_, _) => { await Task.Yield(); try { await click(); } catch (Exception ex) { Report(ex.Message, true); } };
        return button;
    }

    private async Task<bool> Reload(string? target = null, bool visit = false)
    {
        if (navigating && target == null) return false;
        string directory = target ?? currentDirectory;
        long generation = ++viewGeneration;
        try
        {
            var listing = JsonSerializer.SerializeToElement(await controller.CallLocal("workspace", new { dir = directory, visit, includeFolder = true }));
            if (generation != viewGeneration || IsDisposed || controller.ShuttingDown) return false;
            bool changed = !SamePath(currentDirectory, directory);
            var next = listing.GetProperty("entries").EnumerateArray().ToArray();
            libraryRoots = listing.GetProperty("roots").EnumerateArray().Select(item => item.GetString()!).ToArray();
            ReadDisplayStates(listing.GetProperty("state"));
            if (changed || visit && pendingPath != null && !SamePath(selectedPath, pendingPath))
            {
                ClearEditor();
            }
            if (changed)
            {
                selectedPaths.Clear();
                batchMode = false;
            }
            if (changed || pendingPath != null && visit)
            {
                page = filter = 0;
                loading = true;
                search.Clear();
                loading = false;
            }
            entries = next;
            currentFolder = listing.GetProperty("folder");
            currentFolderError = ReadString(listing, "folderError");
            RefreshPreviewVariants();
            currentDirectory = directory;
            if (visit || !loaded)
            {
                recentDirectories.RemoveAll(path => SamePath(path, directory));
                recentDirectories.Insert(0, directory);
                if (recentDirectories.Count > 8) recentDirectories.RemoveAt(8);
            }
            hints.SetToolTip(folderTitle, currentDirectory);
            hints.SetToolTip(folderPath, currentDirectory);
            folderPath.Text = currentDirectory;
            Populate();
            if (!editing && (visit ? pendingPath ?? selectedPath : selectedPath) is { } preferred)
            {
                var entry = FindEditableEntry(preferred);
                if (entry.ValueKind != JsonValueKind.Undefined) Edit(entry);
                else ClearEditor();
            }
            UpdateNavigationButtons();
            tray.Text = "SemantiPath · " + (controller.Enabled ? T("已应用", "Applied") : T("未应用", "Not applied"));
            if (controller.StartupError != null) Report(controller.StartupError, true);
            else if (!loaded || visit) Report(T("已打开文件夹。请选择要编辑的项目。", "Folder opened. Select an item to edit."));
            loaded = true;
            return true;
        }
        catch (Exception ex)
        {
            if (generation == viewGeneration && !IsDisposed) Report(ex.Message, true);
            return false;
        }
    }

    private void ReadDisplayStates(JsonElement state)
    {
        displayStates.Clear();
        if (state.TryGetProperty("recovery", out var recovery))
            foreach (var item in recovery.EnumerateArray())
                if ((ReadString(item, "Path") ?? ReadString(item, "path")) is { } path)
                    displayStates[path] = "recovery";
        if (state.TryGetProperty("display", out var display) && display.ValueKind == JsonValueKind.Object &&
            display.TryGetProperty("items", out var items))
            foreach (var item in items.EnumerateArray())
                if (ReadString(item, "path") is { } path && ReadString(item, "status") is { } result)
                    displayStates[path] = result;
    }

    private static string EntryPath(JsonElement entry) => entry.GetProperty("path").GetString()!;
    private JsonElement FindEditableEntry(string? path) =>
        currentFolder.ValueKind == JsonValueKind.Object && SamePath(EntryPath(currentFolder), path) ? currentFolder :
        entries.FirstOrDefault(item => SamePath(EntryPath(item), path));
    private static string? ReadString(JsonElement entry, string key) =>
        entry.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
    private static bool SamePath(string? left, string? right) => string.Equals(left, right, StringComparison.OrdinalIgnoreCase);
    private string FolderName(string path) => SamePath(path, desktopDirectory) ? T("桌面", "Desktop") :
        Path.GetFileName(Path.TrimEndingDirectorySeparator(path)) is { Length: > 0 } name ? name : path;

    private string DisplayTitle(JsonElement entry) => DisplayManager.SavedLabel(entry, PreviewLanguage);

    private string EntryState(JsonElement entry)
    {
        if (!HasSignatureRecord(entry)) return T("未签名", "Unsigned");
        if (ReadString(entry, "pathState") != "valid") return T("待确认", "Needs attention");
        string path = EntryPath(entry);
        if (displayStates.TryGetValue(path, out var state))
            switch (state)
            {
                case "applied": return T("已同步 Windows", "Synced to Windows");
                case "failed": return T("同步失败", "Apply failed");
                case "recovery": return T("待恢复", "Recovery pending");
                case "stale": return T("待确认", "Needs attention");
                case "unsupported": return T("已签名 · 仅检索", "Signed · search only");
            }
        return CanApply(entry) ? T("已保存 · 待同步", "Saved · not synced") : T("已签名 · 仅检索", "Signed · search only");
    }

    private static bool HasSignatureRecord(JsonElement entry) =>
        entry.TryGetProperty("signed", out var signed) ? signed.ValueKind == JsonValueKind.True :
            ReadString(entry, "id") != null || DisplayManager.SavedLabel(entry, null).Length > 0;

    private static bool ShellNativeSupported(string target) { try { return DisplayManager.Supported(target); } catch { return false; } }

    private void SetEditorEnabled(bool hasSelection)
    {
        bool enabled = hasSelection && !busy && !navigating;
        label.Enabled = description.Enabled = aliases.Enabled = editLanguages.Enabled = save.Enabled = enabled;
        applyItem.Enabled = enabled && !editing && CanApply(FindEditableEntry(selectedPath));
    }

    private void ClearEditor()
    {
        bool wasLoading = loading;
        loading = true;
        selectedPath = null;
        currentTitles = [];
        editing = false;
        foreach (var input in new[] { label, description, purposeNote, aliases, realPath }) input.Clear();
        editorTitle.Text = T("虚拟签名", "Signature");
        editorView.Hide();
        workbench.Show();
        EditorNote(T("从列表选择一个文件或文件夹。", "Select a file or folder in the list."));
        SetEditorEnabled(false);
        loading = wasLoading;
    }

    private void EditorNote(string message, Color? color = null)
    {
        editorFeedback.Text = message;
        editorFeedback.ForeColor = color ?? WorkMuted;
        hints.SetToolTip(editorFeedback, message);
    }

    private void EditorChanged(object? sender, EventArgs args)
    {
        if (loading || selectedPath == null || editing) return;
        editing = true;
        applyItem.Enabled = false;
        EditorNote(T("有未保存的更改。", "Unsaved changes."));
    }

    private bool ConfirmLeaveEditor() => !editing || Confirm(this,
        T("签名尚未保存", "Unsaved signature"),
        T("返回工作台前，可以继续编辑并保存。放弃后，本次修改将丢失。", "Keep editing to save this signature. Discarding removes your unsaved changes."),
        T("放弃修改", "Discard changes"), T("继续编辑", "Keep editing"));

    private void Edit(JsonElement entry)
    {
        loading = true;
        selectedPath = EntryPath(entry);
        currentTitles = entry.TryGetProperty("titles", out var titles) && titles.ValueKind == JsonValueKind.Object ?
            titles.EnumerateObject().Where(item => item.Value.ValueKind == JsonValueKind.String)
                .ToDictionary(item => item.Name, item => item.Value.GetString() ?? "") : [];
        if (previousEditLanguage is not ("zh" or "en") && !currentTitles.ContainsKey(previousEditLanguage))
            previousEditLanguage = "zh";
        label.Text = currentTitles.GetValueOrDefault(previousEditLanguage, "");
        description.Text = ReadString(entry, "signature") ?? "";
        purposeNote.Text = ReadString(entry, "purpose") ?? "";
        aliases.Text = entry.TryGetProperty("aliases", out var names) && names.ValueKind == JsonValueKind.Array ?
            string.Join(", ", names.EnumerateArray().Where(item => item.ValueKind == JsonValueKind.String).Select(item => item.GetString())) : "";
        realPath.Text = selectedPath;
        editorTitle.Text = ReadString(entry, "name") ?? Path.GetFileName(selectedPath);
        string state = EntryState(entry);
        editorState.Text = "●  " + state;
        editorState.ForeColor = state == T("已同步 Windows", "Synced to Windows") ? WorkMint :
            state == T("未签名", "Unsigned") ? WorkMuted : WorkCoral;
        EditorNote(state == T("已同步 Windows", "Synced to Windows") ?
            T("Windows 已采用此项目的签名。", "Windows is using a saved signature for this item.") :
            ReadString(entry, "signature") == null ?
            T("保存后可在工作台搜索。", "Save to make the signature searchable.") :
            ShellNativeSupported(selectedPath) ?
                T("点击「应用此项目到 Windows」同步所选签名版本。", "Apply this item to Windows to use the selected variant.") :
                T("此类型仅支持签名检索，不参与 Windows 显示。", "This type is signature-search only and is not displayed in Windows."));
        hints.SetToolTip(editorTitle, editorTitle.Text);
        editing = false;
        SetEditorEnabled(true);
        loading = false;
        UpdateEditorStack();
        if (!editorView.Visible) { workbench.Hide(); editorView.Show(); }
    }

    private void StoreTitle()
    {
        if (string.IsNullOrWhiteSpace(label.Text)) currentTitles.Remove(previousEditLanguage);
        else currentTitles[previousEditLanguage] = label.Text.Trim();
    }
    private async Task Save()
    {
        if (busy || navigating || selectedPath == null) return;
        StoreTitle();
        string? signature = description.Text.Trim();
        if (signature.Length == 0)
            signature = currentTitles.GetValueOrDefault(previousEditLanguage) ?? currentTitles.Values.FirstOrDefault();
        if (string.IsNullOrWhiteSpace(signature))
        {
            EditorNote(T("填写一个虚拟名称或用途说明后再保存。", "Enter a virtual name or purpose before saving."), WorkError);
            label.Focus();
            return;
        }
        string path = selectedPath;
        string? agentHint = purposeNote.Text.Trim();
        if (agentHint.Length > 200) agentHint = agentHint[..200];
        string[] searchAliases = aliases.Text.Split([',', '，'], StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        var titles = new Dictionary<string, string>(currentTitles);
        await Run(T("正在保存签名…", "Saving signature…"),
            () => controller.Call("sign", new { path, signature, aliases = searchAliases, titles, source = "user",
                purpose = string.IsNullOrEmpty(agentHint) ? null : agentHint }),
            result =>
            {
                var saved = result.GetProperty("entry");
                if (ReadString(result, "shellStatus") is "pending" or "applied" && displayStates.ContainsKey(path))
                    displayStates[path] = result.GetProperty("shellStatus").GetString()!;
                int index = Array.FindIndex(entries, entry => SamePath(EntryPath(entry), path));
                if (index >= 0) entries[index] = saved;
                else if (SamePath(path, currentDirectory)) currentFolder = saved;
                RefreshPreviewVariants();
                Populate();
                Edit(saved);
                EditorNote(ShellNativeSupported(path) ?
                    T("✓  签名已保存。可应用此项目到 Windows。", "✓  Signature saved. You can apply this item to Windows.") :
                    T("✓  签名已保存；此类型仅可搜索，不参与 Windows 显示。", "✓  Signature saved; this type is search-only and is not displayed in Windows."), WorkMint);
            }, reload: false);
    }

    private async Task ChooseFile()
    {
        using var dialog = new OpenFileDialog { CheckFileExists = true, Title = T("选择文件", "Select a file") };
        if (dialog.ShowDialog(this) == DialogResult.OK) await SelectExternalPath(dialog.FileName);
    }

    private async Task SelectExternalPath(string target)
    {
        if (busy || navigating) return;
        string full = Path.GetFullPath(target);
        if (Path.GetDirectoryName(full) is { } parent)
        {
            pendingPath = full;
            await NavigateTo(parent);
        }
    }

    private async Task ChooseFolder()
    {
        using var dialog = new FolderBrowserDialog { InitialDirectory = currentDirectory };
        if (dialog.ShowDialog(this) == DialogResult.OK) await NavigateTo(dialog.SelectedPath);
    }
    private async Task AddRoot()
    {
        using var dialog = new FolderBrowserDialog { Description = T("添加一个本地签名管理目录", "Add a local signature library") };
        if (dialog.ShowDialog(this) == DialogResult.OK)
            await Run(T("正在添加目录…", "Adding library…"), async () => await controller.Call("init", new { dir = dialog.SelectedPath }));
    }
    private async Task Rebind()
    {
        var entry = FindEditableEntry(selectedPath);
        if (entry.ValueKind == JsonValueKind.Undefined || !entry.TryGetProperty("id", out var id))
        { Report(T("请选择已有对象 ID 的签名。", "Select an existing signature with an object ID."), true); return; }
        string? newPath = null;
        if (entry.TryGetProperty("kind", out var kind) && kind.GetString() == "directory" || Directory.Exists(selectedPath))
        {
            using var folder = new FolderBrowserDialog { Description = T("选择此签名的新目标文件夹", "Choose the new target folder") };
            if (folder.ShowDialog(this) == DialogResult.OK) newPath = folder.SelectedPath;
        }
        else
        {
            using var file = new OpenFileDialog { CheckFileExists = true, Title = T("选择此签名的新目标文件", "Choose the new target file") };
            if (file.ShowDialog(this) == DialogResult.OK) newPath = file.FileName;
        }
        if (newPath != null)
        {
            string objectId = id.GetString()!;
            await Run(T("正在重新绑定…", "Rebinding…"), async () => await controller.Call("rebind", new { id = objectId, path = newPath }));
            selectedPath = newPath;
        }
    }
    private Task OpenSelected(bool locate)
    {
        if (selectedPath == null) return Task.CompletedTask;
        if (locate)
        {
            var start = new ProcessStartInfo("explorer.exe") { UseShellExecute = true };
            start.Arguments = "/select,\"" + selectedPath + "\""; Process.Start(start);
        }
        else Process.Start(new ProcessStartInfo(selectedPath) { UseShellExecute = true });
        return Task.CompletedTask;
    }
    private async Task ConnectAi()
    {
        using var dialog = new HostPairingDialog(controller, libraryRoots, currentDirectory);
        dialog.ShowDialog(this);
        await RefreshPairing();
    }
    private bool HasActiveDisplay() =>
        controller.Enabled || controller.Settings.ActiveDirectories.Count > 0 || controller.Settings.ResumeDisplay.Count > 0;

    private Task Settings()
    {
        string originalTheme = UiThemes.Current.Id;
        bool originalReduce = controller.Settings.ReduceMotion;
        string selectedTheme = originalTheme;
        bool selectedReduce = originalReduce;
        bool appearanceChanged = false;
        using (var dialog = new Form { Text = T("设置与恢复", "Settings and recovery"), ClientSize = new Size(760, 644),
            MinimumSize = new Size(620, 560),
            StartPosition = FormStartPosition.CenterParent, Font = Font, Padding = new Padding(20) })
        {
            var panel = WorkGrid();
            panel.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            AddRow(panel, DialogHeading(dialog, T("设置与恢复", "Settings and recovery"),
                T("管理界面风格、开机启动和已应用的 Windows 显示名。",
                    "Manage interface style, startup and applied Windows display names."), WorkMint), 14);

            AddRow(panel, WorkLabel(T("界面风格", "Interface style"), 12, true), 6);
            var themeFlow = WorkFlow();
            themeFlow.WrapContents = true;
            var themeButtons = new List<(string Id, Button Control)>();
            foreach (var info in UiThemes.Catalog)
            {
                string id = info.Id;
                var option = Button(english ? info.NameEn : info.NameZh, null);
                option.AccessibleName = "Theme " + id;
                option.MinimumSize = new Size(132, 40);
                themeButtons.Add((id, option));
                themeFlow.Controls.Add(option);
            }
            AddRow(panel, themeFlow, 4);
            var themeNote = WorkLabel("", 9.5f, false);
            themeNote.ForeColor = WorkMuted;
            themeNote.AutoSize = true;
            AddRow(panel, themeNote, 10);
            var motion = new WorkCheckBox { Text = T("减少界面动效（关闭卡片翻牌与滑入）", "Reduce interface motion (disable card flip and slide)"),
                Checked = selectedReduce, AccessibleName = "Reduce motion" };
            AddRow(panel, motion, 6);
            var appearanceHint = WorkLabel(T("切换风格后窗口会按新外观重新载入。", "Applying a style reloads the window with the new appearance."), 9f, false);
            appearanceHint.ForeColor = WorkMuted;
            AddRow(panel, appearanceHint, 6);
            Button applyAppearance = null!;
            void RefreshAppearance()
            {
                foreach (var (id, control) in themeButtons)
                {
                    ((WorkButton)control).Accent = id == selectedTheme ? WorkCoral : null;
                    control.Invalidate();
                }
                themeNote.Text = UiThemes.Note(selectedTheme, english);
                bool changed = selectedTheme != originalTheme || selectedReduce != originalReduce;
                applyAppearance.Enabled = changed;
                applyAppearance.Text = changed ? T("应用外观", "Apply appearance") : T("外观已应用", "Appearance applied");
                applyAppearance.Invalidate();
            }
            foreach (var (id, control) in themeButtons)
            {
                string themeId = id;
                control.Click += (_, _) => { selectedTheme = themeId; RefreshAppearance(); };
            }
            applyAppearance = Button(T("外观已应用", "Appearance applied"), () => Task.CompletedTask);
            applyAppearance.AccessibleName = "Apply appearance";
            applyAppearance.Enabled = false;
            applyAppearance.MinimumSize = new Size(142, 40);
            applyAppearance.Click += (_, _) =>
            {
                if (selectedTheme == originalTheme && selectedReduce == originalReduce) return;
                controller.SaveUiPreferences(selectedTheme, selectedReduce);
                appearanceChanged = true;
                dialog.DialogResult = DialogResult.OK;
                dialog.Close();
            };
            motion.CheckedChanged += (_, _) => { selectedReduce = motion.Checked; RefreshAppearance(); };
            var appearanceRow = WorkFlow();
            appearanceRow.Controls.Add(applyAppearance);
            AddRow(panel, appearanceRow, 12);
            AddRow(panel, new Panel { Height = 1, BackColor = WorkLine, Dock = DockStyle.Top, Margin = new Padding(0, 0, 0, 8) }, 8);

            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run");
            var startup = new WorkCheckBox { Text = T("登录时启动 SemantiPath", "Start SemantiPath at sign-in"),
                Checked = key?.GetValue("SemantiPath") != null };
            AddRow(panel, startup, 20);
            AddRow(panel, WorkLabel(T("Windows 显示恢复", "Restore Windows display"), 12, true), 7);
            var help = WorkLabel(T("恢复 SemantiPath 在各个文件夹中应用的显示名。签名仍可搜索。",
                "Restore display names applied by SemantiPath. Signatures remain searchable."), 9.5f, false);
            help.ForeColor = WorkMuted;
            AddRow(panel, help, 8);
            var dialogStatus = WorkLabel("", 9.5f, false);
            dialogStatus.ForeColor = WorkMuted;
            Button restore = null!;
            void RefreshRestoreState()
            {
                bool active = HasActiveDisplay();
                restore.Enabled = active;
                dialogStatus.Text = active
                    ? T("当前有已应用的 Windows 显示名，可按需恢复。", "Some Windows display names are currently applied.")
                    : T("当前没有需要恢复的 Windows 显示名。", "No applied Windows display names need restoring.");
            }
            restore = Button(T("恢复全部显示名", "Restore all display names"), async () =>
            {
                await Run(T("正在恢复全部显示名…", "Restoring all display names…"), () => controller.Call("off"));
                RefreshRestoreState();
                dialogStatus.Text = status.Text;
            });
            restore.MinimumSize = new Size(156, 40);
            var actions = WorkFlow();
            actions.Controls.AddRange([restore, Button(T("打开数据目录", "Open data directory"), () =>
            {
                Process.Start(new ProcessStartInfo(AppPaths.Data) { UseShellExecute = true });
                return Task.CompletedTask;
            })]);
            AddRow(panel, actions, 10);
            AddRow(panel, dialogStatus, 12);
            var close = new WorkButton { Text = T("完成", "Done"), AutoSize = true, DialogResult = DialogResult.Cancel };
            var doneRow = WorkFlow();
            doneRow.FlowDirection = FlowDirection.RightToLeft;
            doneRow.Controls.Add(close);
            AddRow(panel, doneRow);
            startup.CheckedChanged += async (_, _) =>
            {
                startup.Enabled = false;
                await Run(T("正在更新设置…", "Updating setting…"),
                    () => controller.Call("autostart", new { enabled = startup.Checked }), reload: false);
                dialogStatus.Text = status.Text;
                startup.Enabled = true;
            };
            dialog.Controls.Add(Scrollable(panel, WorkCanvas, Padding.Empty, frame: false));
            ThemeDialog(dialog, applyAppearance, close);
            RefreshAppearance();
            RefreshRestoreState();
            var activeThemeButton = themeButtons.Where(item => item.Id == selectedTheme).Select(item => item.Control).FirstOrDefault();
            dialog.Shown += (_, _) => { if (activeThemeButton is { Enabled: true } && !activeThemeButton.IsDisposed) activeThemeButton.Focus(); };
            dialog.ShowDialog(this);
        }
        if (appearanceChanged) UiPreferencesChanged?.Invoke();
        return Task.CompletedTask;
    }

    private static bool CanApply(JsonElement entry) => entry.ValueKind == JsonValueKind.Object &&
        ReadString(entry, "id") != null && ReadString(entry, "pathState") == "valid" &&
        DisplayManager.SavedLabel(entry, null).Length > 0 && ShellNativeSupported(EntryPath(entry));
    private Task ApplySelectedItem()
    {
        var entry = FindEditableEntry(selectedPath);
        if (editing || !CanApply(entry) || Path.GetDirectoryName(EntryPath(entry)) is not { } parent) return Task.CompletedTask;
        return ApplyDisplay(parent, previousEditLanguage, [ReadString(entry, "id")], rememberDirectory: false);
    }

    private Task ApplyCurrentFolder() => ApplyDisplay(currentDirectory, PreviewLanguage, entries.Where(CanApply)
        .Select(entry => ReadString(entry, "id")).ToArray());
    private Task ApplyDisplay(string directory, string? language, string?[] ids, bool rememberDirectory = true) =>
        Run(T("正在同步 Windows 显示…", "Syncing Windows display…"),
            () => controller.Call("applyFolder", new { dir = directory, lang = language, ids, rememberDirectory }),
        completion: T("✓  Windows 显示同步完成。", "✓  Windows display synced."));
    private Task RestoreCurrentFolder() => Run(T("正在恢复当前文件夹…", "Restoring current folder…"), async () =>
        await controller.Call("restoreFolder", new { dir = currentDirectory }));
    private async Task Run(string message, Func<Task<object>> operation, Action<JsonElement>? onSuccess = null, bool reload = true,
        string? completion = null)
    {
        if (busy || navigating) return;
        busy = true;
        refreshTimer.Stop();
        viewGeneration++;
        UpdateNavigationButtons();
        SetEditorEnabled(selectedPath != null);
        UpdateBatchButtons();
        Report(message);
        UseWaitCursor = true;
        try
        {
            object result = await operation();
            if (IsDisposed || controller.ShuttingDown) return;
            var json = JsonSerializer.SerializeToElement(result);
            onSuccess?.Invoke(json);
            var details = new List<string>();
            bool savedOnly = false;
            void FindProblems(JsonElement element)
            {
                if (element.ValueKind == JsonValueKind.Object)
                {
                    if (element.TryGetProperty("displayStatus", out var displayStatus) && displayStatus.GetString() == "saved") savedOnly = true;
                    if (element.TryGetProperty("layoutWarning", out var warning)) details.Add(warning.GetString()!);
                    if (element.TryGetProperty("message", out var text) && element.TryGetProperty("status", out var state) &&
                        state.GetString() is "failed" or "stale" or "unsupported") details.Add(text.GetString()!);
                    if (element.TryGetProperty("success", out var success) && success.ValueKind == JsonValueKind.False) details.Add(T("恢复未完成", "Recovery incomplete"));
                    foreach (var property in element.EnumerateObject()) FindProblems(property.Value);
                }
                else if (element.ValueKind == JsonValueKind.Array) foreach (var child in element.EnumerateArray()) FindProblems(child);
            }
            FindProblems(json);
            bool failed = details.Count > 0;
            string text = failed ? string.Join("；", details.Distinct()) :
                savedOnly ? T("签名已保存，Windows 显示未更改。", "Signature saved. Windows display did not change.") :
                completion ?? T("操作已完成。", "Completed.");
            Report(text, failed);
            AppPaths.Log(failed ? "operation issues: " + string.Join("; ", details.Distinct().Take(10)) : "operation completed");
            if (reload) await Reload();
        }
        catch (Exception ex) { AppPaths.Log(ex.ToString()); Report(ex.Message, true); }
        finally
        {
            busy = false;
            if (!IsDisposed)
            {
                UpdateNavigationButtons();
                SetEditorEnabled(selectedPath != null);
                UpdateBatchButtons();
                UseWaitCursor = false;
            }
        }
    }
    private void Report(string text, bool error = false)
    {
        status.Text = text;
        status.ForeColor = error ? WorkError : WorkMuted;
        if (error && editorView.Visible) EditorNote(text, WorkError);
        status.BackColor = WorkCanvas;
        hints.SetToolTip(status, text);
    }
}
