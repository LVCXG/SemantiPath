using System.Diagnostics;
using System.Text.Json;
using static SemantiPath.WorkspaceTheme;
using static SemantiPath.WorkbenchPalette;

namespace SemantiPath;

internal sealed partial class MainWindow
{
    private const int CardsPerPage = 18;
    private readonly ContextMenuStrip places = WorkMenu();
    private readonly TableLayoutPanel cards = new() { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 3, Margin = Padding.Empty };
    private readonly Label folderPath = new() { Dock = DockStyle.Fill, AutoEllipsis = true, ForeColor = WorkMuted };
    private readonly Label pageText = new() { AutoSize = true, ForeColor = WorkMuted, Margin = new Padding(5, 8, 5, 0) };
    private readonly Label windowsState = new() { Dock = DockStyle.Fill, AutoEllipsis = true, ForeColor = WorkMuted };
    private readonly Panel pages = new() { Dock = DockStyle.Fill, AutoScroll = true, Margin = Padding.Empty };
    private readonly SignatureStack editorStack = new() { Dock = DockStyle.Fill, Compact = true };
    private readonly SignatureStack folderStack = new() { Dock = DockStyle.Fill, TabStop = false };
    private readonly Button[] filters = new Button[3];
    private readonly RowStyle headingHeight = new(SizeType.Absolute, 180);
    private Control workbench = null!, editorView = null!;
    private Button connect = null!, previousPage = null!, nextPage = null!, toggle = null!, restoreFolder = null!, save = null!;
    private Button upFolder = null!, editFolder = null!, applyItem = null!;
    private ToolStripMenuItem openItem = null!;
    private int page, filter;
    private bool checkingHosts;
    private string? previewLanguage;
    private string? PreviewLanguage => previewLanguage;
    private Button languageMenu = null!;
    private readonly SortedSet<string> previewLanguages = new(StringComparer.Ordinal) { "zh", "en" };
    private string LanguageName(string? lang) => lang switch { "zh" => T("中文", "Chinese"), "en" => "English",
        null => T("默认签名", "Default signature"), _ => lang };

    private Control BuildLanguageMenu()
    {
        var menu = WorkMenu();
        languageMenu = Button("", () => Task.CompletedTask);
        languageMenu.Click += (_, _) =>
        {
            foreach (var old in menu.Items.Cast<ToolStripItem>().ToArray()) old.Dispose();
            menu.Items.Clear();
            foreach (var lang in new string?[] { null, "zh", "en" }.Concat(previewLanguages.Where(code => code is not ("zh" or "en"))))
                menu.Items.Add(new ToolStripMenuItem(LanguageName(lang).Replace("&", "&&"), null, (_, _) =>
                {
                    previewLanguage = lang;
                    UpdateLanguageMenu();
                    page = 0;
                    Populate(animate: true);
                }) { Checked = lang == PreviewLanguage, AccessibleName = "Preview " + (lang ?? "default") });
        };
        languageMenu.AccessibleName = "Signature preview";
        languageMenu.Margin = Padding.Empty;
        languageMenu.Anchor = AnchorStyles.Right;
        AttachMenu(languageMenu, menu);
        return languageMenu;
    }

    private void UpdateLanguageMenu() => languageMenu.Text = T("签名预览：", "Preview: ") + LanguageName(PreviewLanguage) + "  ▾";

    private void RefreshPreviewVariants()
    {
        previewLanguages.Clear();
        previewLanguages.UnionWith(["zh", "en"]);
        foreach (var entry in entries.Append(currentFolder))
            if (entry.ValueKind == JsonValueKind.Object && entry.TryGetProperty("titles", out var titles) && titles.ValueKind == JsonValueKind.Object)
                foreach (var title in titles.EnumerateObject())
                    previewLanguages.Add(title.Name);
        if (PreviewLanguage is { } code && !previewLanguages.Contains(code)) previewLanguage = null;
        UpdateLanguageMenu();
    }

    private Control BuildWorkbench()
    {
        var shell = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, Margin = Padding.Empty };
        shell.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        shell.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        shell.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        shell.RowStyles.Add(new RowStyle(SizeType.AutoSize));

        var bar = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 5, Padding = new Padding(22, 8, 19, 7), BackColor = WorkHeader, Margin = Padding.Empty };
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 40));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        var mark = new PictureBox { Image = LauncherIcon.ToBitmap(), SizeMode = PictureBoxSizeMode.Zoom,
            Size = new Size(30, 30), Anchor = AnchorStyles.Left, Margin = Padding.Empty };
        mark.Disposed += (_, _) => mark.Image?.Dispose();
        bar.Controls.Add(mark, 0, 0);
        bar.Controls.Add(WorkLabel("SemantiPath", 15, true), 1, 0);
        connect = Button(T("连接 AI", "Connect AI"), ConnectAi);
        connect.AccessibleName = "AI pairing";
        bar.Controls.Add(connect, 2, 0);
        bar.Controls.Add(Button(T("设置", "Settings"), Settings), 3, 0);
        var more = Button("•••", () => Task.CompletedTask);
        more.AccessibleName = "Workbench actions";
        var actions = WorkMenu();
        AddMenuAction(actions, T("刷新工作区", "Refresh workspace"), async () => await Reload());
        AddMenuAction(actions, T("审核候选签名…", "Review signature candidates…"), ReviewSignatureCandidates);
        actions.Items.Add(new ToolStripSeparator());
        AddMenuAction(actions, T("恢复中心…", "Recovery center…"), Settings);
        AttachMenu(more, actions);
        bar.Controls.Add(more, 4, 0);
        bar.Paint += (_, e) =>
        {
            using var pen = new Pen(WorkLine);
            e.Graphics.DrawLine(pen, 0, bar.Height - 1, bar.Width, bar.Height - 1);
        };

        var board = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, Margin = Padding.Empty };
        board.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        board.RowStyles.Add(headingHeight);
        board.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        board.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        board.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        board.RowStyles.Add(new RowStyle(SizeType.AutoSize));

        var heading = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, BackColor = WorkPanel,
            Padding = new Padding(25, 12, 0, 9), Margin = new Padding(0, 0, 0, 19) };
        Border(heading, top: WorkCoral);
        heading.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 64));
        heading.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 36));
        var location = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, Margin = Padding.Empty };
        location.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        location.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        location.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        location.Controls.Add(WorkLabel(T("签名工作台", "Signature workbench"), 30, true), 0, 0);
        var breadcrumb = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, Height = 26, Margin = Padding.Empty };
        breadcrumb.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 120));
        breadcrumb.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        folderTitle.Font = new Font(Font.FontFamily, 12, FontStyle.Bold);
        folderTitle.Margin = Padding.Empty;
        void FitFolderTitle() => breadcrumb.ColumnStyles[0].Width = Math.Min(breadcrumb.Width / 3,
            TextRenderer.MeasureText(folderTitle.Text, folderTitle.Font).Width + LogicalToDeviceUnits(14));
        folderTitle.TextChanged += (_, _) => FitFolderTitle();
        breadcrumb.SizeChanged += (_, _) => FitFolderTitle();
        folderPath.Font = new Font("Consolas", 9f);
        folderPath.TextAlign = ContentAlignment.MiddleLeft;
        breadcrumb.Controls.Add(folderTitle, 0, 0);
        breadcrumb.Controls.Add(folderPath, 1, 0);
        location.Controls.Add(breadcrumb, 0, 1);
        var locationActions = WorkFlow();
        var switchFolder = Button(T("更换位置 ▾", "Change location ▾"), () => Task.CompletedTask);
        places.Opening += (_, args) => { FillPlaces(); args.Cancel = false; };
        AttachMenu(switchFolder, places);
        upFolder = Button(T("上一级", "Up"), NavigateUp);
        editFolder = Button(T("签名此文件夹", "Sign this folder"), () =>
        {
            if (currentFolderError != null) Report(currentFolderError, true);
            else if (currentFolder.ValueKind == JsonValueKind.Object && ConfirmLeaveEditor()) { Edit(currentFolder); label.Focus(); }
            return Task.CompletedTask;
        });
        locationActions.Controls.AddRange([Button(T("打开…", "Open…"), ChooseFolder), switchFolder, upFolder, editFolder]);
        locationActions.Margin = new Padding(0, 7, 0, 0);
        location.Controls.Add(locationActions, 0, 2);
        heading.Controls.Add(location, 0, 0);
        var art = new Panel { Dock = DockStyle.Fill, Margin = new Padding(0, -12, 1, -9), BackColor = Color.FromArgb(42, 63, 74) };
        art.Paint += (_, e) =>
        {
            int slope = LogicalToDeviceUnits(64);
            using var panel = new SolidBrush(WorkPanel);
            using var dots = new SolidBrush(Color.FromArgb(59, 84, 97));
            e.Graphics.FillPolygon(panel, [new Point(0, 0), new Point(slope, 0), new Point(0, art.Height)]);
            int grid = LogicalToDeviceUnits(7);
            for (int y = grid; y < art.Height; y += grid)
                for (int x = art.Width / 2 + (y / grid % 2) * grid / 2; x < art.Width; x += grid)
                    e.Graphics.FillRectangle(dots, x, y, Math.Max(1, grid / 6), Math.Max(1, grid / 6));
        };
        folderStack.BackColor = Color.Transparent;
        folderStack.Dock = DockStyle.None;
        art.Controls.Add(folderStack);
        art.Resize += (_, _) =>
        {
            int width = Math.Min(art.Width, LogicalToDeviceUnits(200));
            folderStack.Bounds = new Rectangle((art.Width - width) / 2, 0, width, art.Height);
        };
        heading.Controls.Add(art, 1, 0);
        board.Controls.Add(heading, 0, 0);

        var tools = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 4, Margin = new Padding(0, 0, 0, 8) };
        var searchWidth = new ColumnStyle(SizeType.Absolute, 440);
        tools.ColumnStyles.Add(searchWidth);
        tools.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        tools.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        tools.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        search.AccessibleName = "Search signatures";
        search.PlaceholderText = T("搜索虚拟名称、原文件名或别名", "Search names, file names, or aliases");
        var searchBox = InputFrame(search, 39, "Ctrl F");
        searchBox.Margin = new Padding(0, 0, 16, 0);
        tools.Controls.Add(searchBox, 0, 0);
        var segments = WorkFlow();
        for (int i = 0; i < filters.Length; i++)
        {
            int target = i;
            filters[i] = Button("", () => { filter = target; page = 0; Populate(); return Task.CompletedTask; });
            filters[i].AccessibleName = new[] { "All signatures", "Unsigned items", "Pending Windows sync" }[i];
            segments.Controls.Add(filters[i]);
        }
        tools.Controls.Add(segments, 1, 0);
        var langButton = BuildLanguageMenu();
        langButton.Margin = new Padding(16, 0, 0, 0);
        hints.SetToolTip(langButton, T("预览已保存的签名版本，不改变界面或真实路径。选中版本在点击“应用到 Windows”后生效。",
            "Preview a saved signature variant. The interface and real path stay the same. Apply to Windows uses the selected variant."));
        tools.Controls.Add(langButton, 3, 0);
        void FitSearch() => searchWidth.Width = Math.Max(LogicalToDeviceUnits(116),
            Math.Min(tools.Width * .41f, tools.Width - segments.PreferredSize.Width - langButton.PreferredSize.Width - langButton.Margin.Horizontal));
        tools.SizeChanged += (_, _) => FitSearch();
        segments.SizeChanged += (_, _) => FitSearch();
        langButton.TextChanged += (_, _) => FitSearch();
        tools.Margin = new Padding(0, 0, 0, 15);
        board.Controls.Add(tools, 0, 1);

        for (int i = 0; i < cards.ColumnCount; i++) cards.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f / cards.ColumnCount));
        pages.Controls.Add(cards);
        board.Controls.Add(pages, 0, 2);
        var paging = WorkFlow();
        previousPage = Button(T("上一页", "Previous page"), () => { page--; Populate(); return Task.CompletedTask; });
        nextPage = Button(T("下一页", "Next page"), () => { page++; Populate(); return Task.CompletedTask; });
        paging.Controls.AddRange([previousPage, pageText, nextPage]);
        board.Controls.Add(paging, 0, 3);

        var actionBar = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 3, BackColor = WorkPanel,
            Padding = new Padding(16, 9, 10, 7), Margin = new Padding(0, 8, 0, 0) };
        actionBar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        actionBar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        actionBar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        var display = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, AutoSize = true, Margin = Padding.Empty };
        display.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        display.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        display.Controls.Add(WorkLabel(T("Windows 显示", "Windows display"), 10, true), 0, 0);
        windowsState.AutoSize = true;
        display.Controls.Add(windowsState, 0, 1);
        restoreFolder = Button(T("恢复当前文件夹", "Restore current folder"), RestoreCurrentFolder);
        toggle = Button(T("应用到 Windows", "Apply to Windows"), ApplyCurrentFolder, WorkMint);
        Border(actionBar, left: WorkMint);
        actionBar.Controls.Add(display, 0, 0);
        actionBar.Controls.Add(restoreFolder, 1, 0);
        actionBar.Controls.Add(toggle, 2, 0);
        board.Controls.Add(actionBar, 0, 4);
        workbench = board;
        save = Button(T("保存签名", "Save signature"), Save, WorkCoral);
        editorView = Editor();
        var body = new Panel { Dock = DockStyle.Fill, Padding = new Padding(31, 18, 31, 10), Margin = Padding.Empty };
        body.Controls.Add(editorView);
        body.Controls.Add(workbench);
        editorView.Hide();
        shell.Controls.Add(bar, 0, 0);
        shell.Controls.Add(body, 0, 1);
        status.AutoSize = true; status.Padding = new Padding(0, 0, 0, 1); status.Margin = new Padding(31, 0, 31, 5);
        shell.Controls.Add(status, 0, 2);
        return shell;
    }

    private static FlowLayoutPanel WorkFlow() => new()
        { Dock = DockStyle.Fill, AutoSize = true, WrapContents = false, Margin = Padding.Empty };

    private Label WorkLabel(string text, float size, bool bold) => new() { Text = text, Dock = DockStyle.Fill, AutoSize = true,
        AutoEllipsis = true, TextAlign = ContentAlignment.MiddleLeft, Margin = Padding.Empty,
        Font = new Font(Font.FontFamily, size, bold ? FontStyle.Bold : FontStyle.Regular) };

    private void FillPlaces()
    {
        foreach (var item in places.Items.Cast<ToolStripItem>().ToArray()) item.Dispose();
        places.Items.Clear();
        void Add(string text, Func<Task> action, bool enabled = true, string? path = null)
        {
            var item = new ToolStripMenuItem(text.Replace("&", "&&")) { ToolTipText = path, Enabled = enabled,
                Checked = path != null && SamePath(path, currentDirectory) };
            item.Click += async (_, _) =>
            {
                await Task.Yield();
                try { await action(); }
                catch (Exception ex) { Report(ex.Message, true); }
            };
            places.Items.Add(item);
        }
        bool idle = !busy && !navigating;
        Add(T("打开文件夹…", "Open folder…"), ChooseFolder, idle);
        Add(T("输入路径…", "Enter path…"), EnterLocation, idle);
        Add(T("选择文件…", "Choose file…"), ChooseFile, idle);
        Add(T("添加常用位置…", "Add a library…"), AddRoot, idle);
        Add(T("上一级", "Parent folder"), NavigateUp, idle && Directory.GetParent(currentDirectory) != null);
        Add(T("在资源管理器中打开", "Open in Explorer"), () => { Process.Start(new ProcessStartInfo(currentDirectory) { UseShellExecute = true }); return Task.CompletedTask; }, idle);
        places.Items.Add(new ToolStripSeparator());
        foreach (string path in new[] { currentDirectory, desktopDirectory }.Concat(libraryRoots).Concat(recentDirectories).Distinct(StringComparer.OrdinalIgnoreCase))
            Add(path == currentDirectory || SamePath(path, desktopDirectory) ? FolderName(path) : path,
                () => NavigateTo(path), idle, path);

    }

    private void AddMenuAction(ContextMenuStrip menu, string text, Func<Task> action)
    {
        menu.Items.Add(text, null, async (_, _) =>
        {
            await Task.Yield();
            try { await action(); }
            catch (Exception ex) { Report(ex.Message, true); }
        });
    }

    private async Task EnterLocation()
    {
        if (busy || navigating) return;
        using var dialog = new Form { Text = T("打开位置", "Open location"), ClientSize = new Size(540, 182),
            StartPosition = FormStartPosition.CenterParent, FormBorderStyle = FormBorderStyle.FixedDialog,
            Font = Font, Padding = new Padding(18) };
        var input = new TextBox { Text = currentDirectory, AccessibleName = "Folder path" };
        var open = new WorkButton { Text = T("打开", "Open"), AutoSize = true, DialogResult = DialogResult.OK };
        var cancel = new WorkButton { Text = T("取消", "Cancel"), AutoSize = true, DialogResult = DialogResult.Cancel };
        var buttons = WorkFlow();
        buttons.Dock = DockStyle.Bottom; buttons.FlowDirection = FlowDirection.RightToLeft;
        buttons.Controls.AddRange([open, cancel]);
        var frame = InputFrame(input, 42);
        var panel = WorkGrid();
        AddRow(panel, DialogHeading(dialog, T("打开位置", "Open location"),
            T("输入要浏览的文件夹路径。", "Enter the folder path you want to browse.")), 9);
        AddRow(panel, frame);
        dialog.Controls.Add(panel); dialog.Controls.Add(buttons);
        dialog.AcceptButton = open;
        ThemeDialog(dialog, open, cancel);
        dialog.FormBorderStyle = FormBorderStyle.FixedDialog;
        input.BorderStyle = BorderStyle.None;
        dialog.ActiveControl = input;
        input.SelectAll();
        if (dialog.ShowDialog(this) == DialogResult.OK) await NavigateTo(input.Text);
    }

    private void Populate(bool animate = false)
    {
        if (loading) return;
        var query = search.Text.Trim();
        var states = entries.Select(entry => (Entry: entry, State: EntryState(entry))).ToArray();
        var matches = states.Where(item =>
        {
            var entry = item.Entry;
            return query.Length == 0 ||
            (ReadString(entry, "name") ?? Path.GetFileName(EntryPath(entry))).Contains(query, StringComparison.OrdinalIgnoreCase) ||
            (ReadString(entry, "signature") ?? "").Contains(query, StringComparison.OrdinalIgnoreCase) ||
            SearchValues(entry, "titles", query) || SearchValues(entry, "aliases", query);
        }).ToArray();
        var unsigned = T("未签名", "Unsigned");
        var pending = T("已保存 · 待同步", "Saved · not synced");
        int[] counts = [matches.Length, matches.Count(item => item.State == unsigned), matches.Count(item => item.State == pending)];
        string[] names = [T("全部", "All"), T("待签名", "Unsigned"), T("待同步", "Not synced")];
        for (int i = 0; i < filters.Length; i++)
        {
            filters[i].Text = $"{names[i]}  {counts[i]}";
            ((WorkButton)filters[i]).Accent = i == filter ? WorkCoral : null;
            filters[i].Invalidate();
        }
        var visible = matches.Where(item => filter == 0 || item.State == (filter == 1 ? unsigned : pending)).ToArray();
        var preview = entries.FirstOrDefault(entry => ReadString(entry, "signature") != null);
        int totalPages = Math.Max(1, (visible.Length + CardsPerPage - 1) / CardsPerPage);
        page = Math.Clamp(page, 0, totalPages - 1);
        pageText.Text = $"{page + 1} / {totalPages}";
        previousPage.Enabled = page > 0; nextPage.Enabled = page + 1 < totalPages;
        pageText.Parent!.Visible = totalPages > 1;
        cards.SuspendLayout();
        try
        {
            while (cards.Controls.Count > 0) cards.Controls[0].Dispose();
            cards.RowStyles.Clear();
            cards.RowCount = 0;
            foreach (var (entry, state) in visible.Skip(page * CardsPerPage).Take(CardsPerPage))
            {
                string path = EntryPath(entry);
                string name = ReadString(entry, "name") ?? Path.GetFileName(path);
                string title = DisplayTitle(entry);
                string type = ReadString(entry, "kind") == "directory" ? "DIR" : Path.GetExtension(name).TrimStart('.').ToUpperInvariant();
                bool syncedToWindows = state == T("已同步 Windows", "Synced to Windows");
                var card = new SignatureTile(string.IsNullOrWhiteSpace(title) ? name : title, name, type, state,
                    syncedToWindows ? WorkMint : state == pending ? WorkCoral : WorkMuted, syncedToWindows);
                card.Height = LogicalToDeviceUnits(102);
                int column = cards.Controls.Count % cards.ColumnCount;
                int gap = LogicalToDeviceUnits(7);
                card.Margin = new Padding(column * gap, 0, (cards.ColumnCount - 1 - column) * gap, LogicalToDeviceUnits(16));
                card.Click += async (_, _) =>
                {
                    if (busy || navigating) return;
                    if (type == "DIR") await NavigateTo(path);
                    else if (ConfirmLeaveEditor()) { Edit(entry); label.Focus(); }
                };
                int index = cards.Controls.Count;
                cards.Controls.Add(card, index % cards.ColumnCount, index / cards.ColumnCount);
                hints.SetToolTip(card, $"{name}\n{state}");
            }
            if (cards.Controls.Count == 0)
            {
                var empty = WorkLabel(query.Length > 0 || filter > 0 ? T("没有匹配的签名", "No matching signatures") :
                    T("这个文件夹没有可显示的项目", "This folder has no items to show"), 12, false);
                empty.Height = LogicalToDeviceUnits(60);
                cards.Controls.Add(empty, 0, 0);
                cards.SetColumnSpan(empty, cards.ColumnCount);
            }
        }
        finally { cards.ResumeLayout(); }
        pages.AutoScrollPosition = Point.Empty;

        if (preview.ValueKind == JsonValueKind.Object)
        {
            string front = PreviewLanguage ?? "";
            string rear = T("原名", "REAL");
            folderStack.Set(front, DisplayTitle(preview), rear, ReadString(preview, "name") ?? Path.GetFileName(EntryPath(preview)), animate);
        }
        else folderStack.Set("zh", T("虚拟签名", "Signature"), "en", "");
        string folderSignature = currentFolder.ValueKind == JsonValueKind.Object ? DisplayTitle(currentFolder) : "";
        folderTitle.Text = string.IsNullOrWhiteSpace(folderSignature) ? FolderName(currentDirectory) : folderSignature;
        int synced = states.Count(item => item.State == T("已同步 Windows", "Synced to Windows"));
        int queued = states.Count(item => item.State == pending);
        windowsState.Text = T($"已同步 {synced} 项 · 待同步 {queued} 项", $"{synced} synced · {queued} pending");
    }

    private static bool SearchValues(JsonElement entry, string key, string query) =>
        entry.TryGetProperty(key, out var values) && (values.ValueKind switch {
            JsonValueKind.Object => values.EnumerateObject().Any(item => Match(item.Value, query)),
            JsonValueKind.Array => values.EnumerateArray().Any(item => Match(item, query)), _ => false
        });

    private static bool Match(JsonElement value, string query) =>
        value.ValueKind == JsonValueKind.String && value.GetString()!.Contains(query, StringComparison.OrdinalIgnoreCase);

    private bool ReturnToWorkbench()
    {
        if (!editorView.Visible) return true;
        if (busy || navigating || !ConfirmLeaveEditor()) return false;
        ClearEditor();
        return true;
    }

    private Task OpenOrBrowse() => selectedPath != null && Directory.Exists(selectedPath) ? NavigateTo(selectedPath) : OpenSelected(false);

    private void UpdateEditorStack(bool animate = false)
    {
        string other = previousEditLanguage == "en" ? "zh" : "en";
        editorStack.Set(previousEditLanguage, label.Text, other, editorTitle.Text, animate);
        editorDisplay.Text = string.IsNullOrWhiteSpace(label.Text) ? editorTitle.Text : label.Text.Trim();
        string[] tabs = ["zh", "en", previousEditLanguage is "zh" or "en" ? "" : previousEditLanguage];
        for (int i = 0; i < tabs.Length; i++)
        {
            ((WorkButton)editTabs[i]).Accent = tabs[i] == previousEditLanguage ? WorkCoral : null;
            editTabs[i].Invalidate();
        }
        editTabs[2].Text = tabs[2].Length == 0 ? T("自定义 ▾", "Custom ▾") : tabs[2] + " ▾";
        openItem.Text = selectedPath != null && Directory.Exists(selectedPath) ? T("进入文件夹", "Enter folder") : T("打开文件", "Open file");
    }

    private async Task RefreshPairing()
    {
        if (checkingHosts || IsDisposed || !Visible) return;
        checkingHosts = true;
        try
        {
            var result = (JsonElement)await controller.Call("hostStatuses");
            if (IsDisposed) return;
            var linked = result.GetProperty("hosts").EnumerateArray().Where(item => ReadString(item, "action") == "managed")
                .Select(item => item.GetProperty("host")).ToArray();
            connect.Text = linked.Length switch
            {
                0 => T("连接 AI", "Connect AI"),
                1 => "●  " + ReadString(linked[0], "name") + (ReadString(linked[0], "mode") == "tool-call" ? " · MCP" : T(" · 已配对", " · Paired")),
                _ => T($"AI · 已配对 {linked.Length}", $"AI · {linked.Length} paired")
            };
            hints.SetToolTip(connect, T("显示已核对的宿主配置。工具是否可用，以宿主实际调用为准。",
                "Shows checked host configuration. Verify tool use in the host."));
        }
        catch (Exception ex) { if (!IsDisposed) hints.SetToolTip(connect, ex.Message); }
        finally { checkingHosts = false; }
    }
}
