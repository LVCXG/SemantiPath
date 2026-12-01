using System.Text.Json;

namespace SemantiPath;

internal sealed class HostPairingDialog : Form
{
    private sealed record HostItem(string Id, string Name, bool Configurable, string State)
    {
        public override string ToString() => $"{Name} · {State}";
    }

    private readonly Controller controller;
    private readonly ListBox hosts = new() { Dock = DockStyle.Fill, IntegralHeight = false, AccessibleName = "AI hosts" };
    private readonly ComboBox scope = new() { Dock = DockStyle.Top, DropDownStyle = ComboBoxStyle.DropDownList,
        AccessibleName = "WorkBuddy 查询目录", Visible = false };
    private readonly RichTextBox details = new() { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true, DetectUrls = false,
        ScrollBars = RichTextBoxScrollBars.Both, WordWrap = false, BorderStyle = BorderStyle.None, AccessibleName = "Pairing details" };
    private readonly WorkButton install = new() { Text = "预览后安装", AutoSize = true, Enabled = false };
    private readonly WorkButton remove = new() { Text = "移除配对", AutoSize = true, Enabled = false };
    private readonly WorkButton preview = new() { Text = "预览配置变更", AutoSize = true };
    private readonly WorkButton refresh = new() { Text = "刷新配对状态", AutoSize = true };
    private readonly WorkButton previewAll = new() { Text = "预览全部", AutoSize = true };
    private readonly WorkButton close = new() { Text = "关闭", AccessibleName = "Close AI pairing", AutoSize = true };
    private readonly List<JsonElement> plans = [];
    private readonly Dictionary<string, JsonElement> statuses = [];
    private bool busy;
    private bool canRemove;
    private static bool CanApply(string? action) => action is "install" or "update" or "repair-missing";

    internal HostPairingDialog(Controller controller, string[] roots, string currentDirectory)
    {
        this.controller = controller;
        scope.Items.AddRange(roots);
        scope.SelectedIndex = Array.FindIndex(roots, path => path.Equals(currentDirectory, StringComparison.OrdinalIgnoreCase));
        if (scope.SelectedIndex < 0 && roots.Length == 1) scope.SelectedIndex = 0;
        Text = "AI 配对 · SemantiPath";
        Size = new Size(940, 520); MinimumSize = new Size(790, 430);
        StartPosition = FormStartPosition.CenterParent; Font = new Font("Microsoft YaHei UI", 9.5f);
        var body = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(16), ColumnCount = 2, RowCount = 3 };
        body.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 245));
        body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        body.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        body.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        body.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        var heading = WorkspaceTheme.DialogHeading(this, "AI 配对", "选择宿主查看配对状态和变更预览。工具可用性需在宿主中验证。",
            WorkbenchPalette.WorkMint);
        body.Controls.Add(heading, 0, 0); body.SetColumnSpan(heading, 2);
        var listSurface = new Panel { Dock = DockStyle.Fill, BackColor = WorkbenchPalette.WorkPanel, Padding = new Padding(6) };
        var detailSurface = new Panel { Dock = DockStyle.Fill, BackColor = WorkbenchPalette.WorkPanel, Padding = new Padding(12) };
        listSurface.Controls.Add(hosts);
        detailSurface.Controls.Add(details);
        detailSurface.Controls.Add(scope);
        WorkspaceTheme.Border(listSurface);
        WorkspaceTheme.Border(detailSurface);
        body.Controls.Add(listSurface, 0, 1);
        body.Controls.Add(detailSurface, 1, 1);
        var commands = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = Padding.Empty };
        var changes = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.RightToLeft, Margin = Padding.Empty };
        var copy = new WorkButton { Text = "复制 MCP 配置", AutoSize = true };
        commands.Controls.AddRange([refresh, previewAll, copy]);
        changes.Controls.AddRange([close, install, preview, remove]);
        var footer = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, Margin = new Padding(0, 6, 0, 0) };
        footer.Controls.Add(commands, 0, 0);
        footer.Controls.Add(changes, 0, 1);
        body.Controls.Add(footer, 0, 2); body.SetColumnSpan(footer, 2); Controls.Add(body);
        WorkspaceTheme.ThemeDialog(this, install, close);
        if (!SystemInformation.HighContrast)
        {
            details.BackColor = WorkbenchPalette.WorkPanel;
            details.ForeColor = WorkbenchPalette.WorkInk;
            hosts.BorderStyle = BorderStyle.None;
            hosts.DrawMode = DrawMode.OwnerDrawFixed;
            hosts.Layout += (_, _) => hosts.ItemHeight = Math.Max(1, hosts.Font.Height + hosts.LogicalToDeviceUnits(12));
            hosts.DrawItem += (_, args) =>
            {
                bool selected = (args.State & DrawItemState.Selected) != 0;
                using var background = new SolidBrush(selected ? WorkbenchPalette.WorkMint : WorkbenchPalette.WorkPanel);
                args.Graphics.FillRectangle(background, args.Bounds);
                if (args.Index < 0) return;
                var area = Rectangle.Inflate(args.Bounds, -hosts.LogicalToDeviceUnits(8), 0);
                TextRenderer.DrawText(args.Graphics, hosts.GetItemText(hosts.Items[args.Index]), hosts.Font, area,
                    selected ? WorkbenchPalette.WorkShade : WorkbenchPalette.WorkInk,
                    TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
                args.DrawFocusRectangle();
            };
        }
        close.Click += (_, _) => Close();
        hosts.SelectedIndexChanged += (_, _) => { if (!busy) ShowSelected(); };
        scope.SelectedIndexChanged += (_, _) => { if (!busy) ShowSelected(); };
        preview.Click += async (_, _) => await Run(() => Inspect(false, true));
        previewAll.Click += async (_, _) => await Run(() => Inspect(true, true));
        refresh.Click += async (_, _) => await Run(() => LoadHosts(true));
        install.Click += async (_, _) => await Run(InstallSelected);
        remove.Click += async (_, _) => await Run(RemoveSelected);
        copy.Click += (_, _) => { if (Selected?.Id != WorkBuddy) CopyManualConfig(); };
        hosts.SelectedIndexChanged += (_, _) => copy.Visible = Selected?.Id != WorkBuddy;
        Shown += async (_, _) => await Run(() => LoadHosts());
        FormClosing += (_, args) => { if (busy) args.Cancel = true; };
    }

    private HostItem? Selected => hosts.SelectedItem as HostItem;
    private const string WorkBuddy = "workbuddy-desktop";

    private async Task Run(Func<Task> action)
    {
        if (busy) return;
        busy = true;
        scope.Enabled = false;
        hosts.Enabled = preview.Enabled = previewAll.Enabled = refresh.Enabled = close.Enabled = install.Enabled = remove.Enabled = false;
        try { await action(); }
        catch (Exception ex) { details.Text = ex.Message; plans.Clear(); canRemove = false; }
        finally
        {
            busy = false;
            hosts.Enabled = close.Enabled = refresh.Enabled = true;
            UpdateActions();
        }
    }

    private async Task LoadHosts(bool refreshStatus = false)
    {
        string? selectedId = Selected?.Id;
        details.Text = "正在读取已安装宿主的配对状态…";
        plans.Clear();
        statuses.Clear();
        canRemove = false;
        var result = (JsonElement)await controller.Call("hostStatuses", new { refresh = refreshStatus });
        hosts.Items.Clear();
        foreach (var status in result.GetProperty("hosts").EnumerateArray())
        {
            var item = status.GetProperty("host");
            string id = item.GetProperty("id").GetString()!;
            string name = item.GetProperty("name").GetString()!;
            bool configurable = item.GetProperty("configurable").GetBoolean();
            statuses[id] = status;
            if (id == WorkBuddy && status.TryGetProperty("lookupRoot", out var savedRoot) && savedRoot.GetString() is { } root)
                scope.SelectedIndex = Array.FindIndex(scope.Items.Cast<string>().ToArray(),
                    path => path.Equals(root, StringComparison.OrdinalIgnoreCase));
            string state = StateLabel(status.GetProperty("action").GetString(), id == WorkBuddy);
            int index = hosts.Items.Add(new HostItem(id, name, configurable, state));
            if (id == selectedId) hosts.SelectedIndex = index;
        }
        if (hosts.Items.Count == 0) { details.Text = "未发现已知 AI 宿主。"; return; }
        if (hosts.SelectedIndex < 0) hosts.SelectedIndex = 0;
        ShowSelected();
    }

    private static string StateLabel(string? action, bool workBuddy) => action switch {
        "managed" => workBuddy ? "配置已保存" : "已配对", "install" or "select-root" => "未配对", "update" => "待更新",
        "repair-missing" => "待修复", "external" => "已配置（外部）", "conflict" => "配置冲突",
        "error" => "检查失败", _ => "手动接入"
    };

    private void UpdateActions()
    {
        bool workBuddy = Selected?.Id == WorkBuddy;
        scope.Enabled = !busy;
        preview.Text = workBuddy ? "预览配对" : "预览配置变更";
        preview.Enabled = !busy && Selected?.Configurable == true && (!workBuddy || scope.SelectedItem is string);
        previewAll.Enabled = !busy && hosts.Items.Cast<HostItem>().Any(host => host.Configurable && host.Id != WorkBuddy);
        install.Enabled = !busy && plans.Count > 0;
        install.Text = plans.Count > 1 ? $"应用 {plans.Count} 项配对" : workBuddy ? "确认配对" : "应用预览";
        remove.Enabled = !busy && canRemove;
    }

    private void ShowSelected()
    {
        plans.Clear();
        canRemove = false;
        scope.Visible = Selected is { Id: WorkBuddy, Configurable: true };
        if (Selected is { } host && statuses.TryGetValue(host.Id, out var status))
        {
            var action = status.GetProperty("action").GetString();
            canRemove = action is "managed" or "update" or "repair-missing";
            var lines = new List<string> { $"{host.Name} · {StateLabel(action, host.Id == WorkBuddy)}" };
            if (status.TryGetProperty("checkedAt", out var time) && time.TryGetDateTimeOffset(out var checkedAt))
                lines.Add($"配置核对时间　{checkedAt.ToLocalTime():HH:mm:ss}");
            if (status.TryGetProperty("host", out var info))
            {
                if (info.TryGetProperty("version", out var version) && version.GetString() is { Length: > 0 } number)
                    lines.Add("宿主版本　" + number);
                string? mode = info.GetProperty("mode").GetString();
                lines.Add(mode switch {
                    "tool-call" => "接入方式　MCP 工具调用",
                    "transparent-structured-files" => "接入方式　结构化文件路径映射",
                    _ => "接入方式　手动设置"
                });
                if (info.TryGetProperty("configPath", out var file)) lines.Add("配置位置　" + file.GetString());
                if (action is "managed" or "external")
                {
                    lines.Add("当前配置已保存，无需再次安装。实际工具调用请在宿主内验证。");
                    if (mode == "tool-call") lines.Add("在宿主新会话中查看 sp_resolve，使用已保存的签名验证真实路径。");
                    if (mode == "transparent-structured-files") lines.Add("开启宿主的新会话或使用 /hooks 检查钩子。");
                }
            }
            lines.AddRange(status.GetProperty("warnings").EnumerateArray().Select(x => x.GetString() ?? ""));
            if (scope.Visible && scope.SelectedItem == null)
                lines.Add(scope.Items.Count == 0 ? "请先在工作台登记一个签名库。" : "请在上方选择 WorkBuddy 可以查询的签名库。");
            details.Lines = lines.ToArray();
        }
        UpdateActions();
    }

    private async Task Inspect(bool all, bool showChanges)
    {
        plans.Clear();
        canRemove = false;
        details.Text = "正在检查配置…";
        var lines = new List<string>();
        IEnumerable<HostItem> selected = all ? hosts.Items.Cast<HostItem>().Where(host => host.Id != WorkBuddy)
            : Selected is { } item ? [item] : [];
        foreach (var host in selected)
        {
            JsonElement result;
            try { result = (JsonElement)await controller.Call("hostPreview", new {
                id = host.Id, lookupRoot = host.Id == WorkBuddy ? scope.SelectedItem as string : null
            }); }
            catch (Exception ex) { lines.Add($"{host.Name} · {ex.Message}"); continue; }
            var info = result.GetProperty("host");
            var action = result.GetProperty("action").GetString();
            var state = StateLabel(action, host.Id == WorkBuddy);
            var version = info.TryGetProperty("version", out var v) ? v.GetString() : "";
            var mode = info.GetProperty("mode").GetString() switch {
                "tool-call" => "MCP 工具调用", "transparent-structured-files" => "结构化路径映射", _ => "手动接入"
            };
            lines.Add($"{host.Name} {version} · {state} · {mode}");
            lines.AddRange(result.GetProperty("warnings").EnumerateArray().Select(x => x.GetString() ?? ""));
            if (showChanges && host.Configurable && CanApply(action))
            {
                plans.Add(result);
                if (host.Id == WorkBuddy)
                {
                    lines.Add("查询目录　" + result.GetProperty("lookupRoot").GetString());
                    lines.Add("写入位置　" + info.GetProperty("configPath").GetString());
                    lines.Add("只提供签名查询和路径验证。点击「确认配对」保存。");
                }
                else lines.Add(JsonSerializer.Serialize(result.GetProperty("changes"), AppPaths.Json));
            }
            if (!all) canRemove = action is "managed" or "update" or "repair-missing";
            lines.Add("");
        }
        details.Text = string.Join("\r\n", lines);
    }

    private async Task InstallSelected()
    {
        if (plans.Count == 0) return;
        bool workBuddy = plans.Count == 1 && plans[0].GetProperty("host").GetProperty("id").GetString() == WorkBuddy;
        string message = workBuddy
            ? "将向 WorkBuddy 用户配置写入仅限所选目录的只读 MCP 条目。"
            : $"将写入刚才预览的 {plans.Count} 项宿主配置。";
        if (!WorkspaceTheme.Confirm(this, "确认 AI 配对", message, "应用配对", "返回预览")) return;
        var results = new List<string>();
        foreach (var plan in plans)
        {
            var host = plan.GetProperty("host");
            string? id = host.GetProperty("id").GetString();
            string? name = host.GetProperty("name").GetString();
            details.Text = $"正在应用 {name} 的配对配置…";
            try
            {
                string? lookupRoot = plan.TryGetProperty("lookupRoot", out var root) ? root.GetString() : null;
                await controller.Call("hostInstall", new { id, lookupRoot, previewId = plan.GetProperty("planId").GetString() });
                results.Add(workBuddy ? $"{name} · 配置已保存，等待宿主确认并验证工具调用" : $"{name} · 已配置");
            }
            catch (Exception ex) { results.Add($"{name} · {ex.Message}"); }
        }
        await LoadHosts(true);
        details.Text = string.Join("\r\n", results) + "\r\n\r\n" + details.Text;
    }

    private async Task RemoveSelected()
    {
        if (Selected is not { } host) return;
        if (!WorkspaceTheme.Confirm(this, "移除 AI 配对", $"将从 {host.Name} 移除 SemantiPath 管理的配置。",
            "移除配对", "取消")) return;
        details.Text = $"正在移除 {host.Name} 的配对…";
        await controller.Call("hostRemove", new { id = host.Id });
        await LoadHosts(true);
        details.Text = "SemantiPath 配对已移除。\r\n\r\n" + details.Text;
    }

    private void CopyManualConfig()
    {
        string node = Path.Combine(AppPaths.Base, "runtime", "node.exe");
        string server = Path.Combine(AppPaths.Base, "app", "src", "mcp", "server.js");
        var config = JsonSerializer.Serialize(new { mcpServers = new { semantipath = new
            { command = node, args = new[] { server }, env = new {
                SEMANTIPATH_APP = Path.Combine(AppPaths.Base, "SemantiPath.exe"), SEMANTIPATH_HOME = AppPaths.Data
            } } } }, AppPaths.Json);
        Clipboard.SetText(config);
        details.Text = "已复制本地 stdio MCP 配置。请先核对所选客户端支持的配置格式，再手动粘贴。\r\n\r\n" + details.Text;
    }
}
