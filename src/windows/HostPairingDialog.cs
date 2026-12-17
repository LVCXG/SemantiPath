using System.Text.Json;
using System.Text.Json.Nodes;

namespace SemantiPath;

internal sealed class HostPairingDialog : Form
{
    private sealed record HostItem(string Id, string Name, bool Configurable, string? Action,
        bool LookupRoot, bool NeedsInstruction)
    {
        public override string ToString() => $"{Name} · {StateLabel(Action, LookupRoot)}";
    }

    private readonly Controller controller;
    private readonly ListBox hosts = new() { Dock = DockStyle.Fill, IntegralHeight = false,
        AccessibleName = "MCP hosts" };
    private readonly WorkButton scope = new() { Text = "选择签名库 ▾", Dock = DockStyle.Top,
        AccessibleName = "签名库", Height = 42, MinimumSize = new Size(140, 42),
        Padding = new Padding(12, 2, 12, 2) };
    private readonly ContextMenuStrip scopeMenu = WorkspaceTheme.WorkMenu(checkMargin: true);
    private readonly ToolTip hints = new() { ShowAlways = true };
    private string[] scopeRoots = [];
    private string? scopeRoot;
    private readonly RichTextBox details = new() { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true,
        DetectUrls = false, ScrollBars = RichTextBoxScrollBars.Vertical, WordWrap = true,
        BorderStyle = BorderStyle.None, AccessibleName = "Pairing details" };
    private readonly Label summary = new() { Dock = DockStyle.Fill, AutoEllipsis = true,
        TextAlign = ContentAlignment.MiddleLeft, ForeColor = WorkbenchPalette.WorkMuted,
        Padding = new Padding(4, 0, 0, 0), AccessibleName = "MCP 配置状态" };
    private readonly WorkButton pairAll = new() { Text = "写入 MCP", Width = 124, Height = 40,
        AccessibleName = "写入所有可配置宿主的 MCP 配置" };
    private readonly WorkButton remove = new() { Text = "移除配置", Width = 124, Height = 40, Enabled = false,
        AccessibleName = "移除选中宿主的 MCP 配置" };
    private readonly WorkButton copy = new() { Text = "复制配置", Width = 124, Height = 40, Enabled = false,
        AccessibleName = "复制 MCP 配置" };
    private readonly WorkButton close = new() { Text = "关闭", AccessibleName = "关闭 MCP 配置窗口", Width = 92, Height = 40 };
    private readonly List<JsonElement> plans = [];
    private readonly Dictionary<string, JsonElement> statuses = [];
    private readonly Dictionary<string, string> copyKinds = [];
    private bool busy;
    private bool canRemove;
    private static bool CanApply(string? action) => action is "install" or "update" or "repair-missing";

    private static bool NeedsInstructionFor(JsonElement status) =>
        status.GetProperty("action").GetString() == "managed"
        && status.TryGetProperty("instruction", out var instruction)
        && instruction.ValueKind == JsonValueKind.Object
        && instruction.TryGetProperty("action", out var action)
        && action.GetString() is "install" or "update";

    private static string InstructionLabel(string? action, bool present) => action switch
    {
        "current" => "已注入",
        "unsupported" => "不适用",
        "update" => present ? "待更新" : "未注入",
        "install" or "absent" => "未注入",
        _ => "未知"
    };

    internal HostPairingDialog(Controller controller, string[] roots, string currentDirectory)
    {
        this.controller = controller;
        scopeRoots = roots;
        Text = "MCP 配置 · SemantiPath";
        Size = new Size(980, 600); MinimumSize = new Size(820, 500);
        StartPosition = FormStartPosition.CenterParent; Font = new Font("Microsoft YaHei UI", 9.5f);
        var body = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(16), ColumnCount = 2, RowCount = 3 };
        body.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 300));
        body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        body.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        body.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        body.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        var heading = WorkspaceTheme.DialogHeading(this, "MCP 配置",
            "选择签名库，写入 MCP 配置。",
            WorkbenchPalette.WorkMint);
        body.Controls.Add(heading, 0, 0); body.SetColumnSpan(heading, 2);
        var listSurface = new Panel { Dock = DockStyle.Fill, BackColor = WorkbenchPalette.WorkPanel, Padding = new Padding(6) };
        var detailSurface = new Panel { Dock = DockStyle.Fill, BackColor = WorkbenchPalette.WorkPanel, Padding = new Padding(12) };
        var scopeLabel = new Label { Text = "签名库", Dock = DockStyle.Top,
            AutoSize = true, ForeColor = WorkbenchPalette.WorkMuted, Padding = new Padding(2, 0, 0, 6) };
        listSurface.Controls.Add(hosts);
        var detailBody = new Panel { Dock = DockStyle.Fill, BackColor = WorkbenchPalette.WorkPanel,
            Padding = new Padding(0, 12, 0, 0) };
        detailBody.Controls.Add(details);
        detailSurface.Controls.Add(detailBody);
        detailSurface.Controls.Add(scope);
        detailSurface.Controls.Add(scopeLabel);
        WorkspaceTheme.Border(listSurface);
        WorkspaceTheme.Border(detailSurface);
        body.Controls.Add(listSurface, 0, 1);
        body.Controls.Add(detailSurface, 1, 1);
        var actions = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = Padding.Empty,
            FlowDirection = FlowDirection.RightToLeft, WrapContents = false };
        actions.Controls.AddRange([pairAll, remove, copy, close]);
        var footer = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 2,
            RowCount = 1, Margin = new Padding(0, 6, 0, 0) };
        footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        footer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        footer.Controls.Add(summary, 0, 0);
        footer.Controls.Add(actions, 1, 0);
        body.Controls.Add(footer, 0, 2); body.SetColumnSpan(footer, 2); Controls.Add(body);
        WorkspaceTheme.ThemeDialog(this, pairAll, close);
        details.Font = new Font("Microsoft YaHei UI", 10f);
        pairAll.MinimumSize = remove.MinimumSize = copy.MinimumSize = new Size(124, 40);
        close.MinimumSize = new Size(92, 40);
        pairAll.Padding = remove.Padding = copy.Padding = close.Padding = new Padding(8, 2, 8, 2);
        if (!SystemInformation.HighContrast)
        {
            details.BackColor = WorkbenchPalette.WorkPanel;
            details.ForeColor = WorkbenchPalette.WorkInk;
            hosts.BorderStyle = BorderStyle.None;
            hosts.DrawMode = DrawMode.OwnerDrawFixed;
            hosts.Layout += (_, _) =>
            {
                int height = hosts.Font.Height + hosts.LogicalToDeviceUnits(17);
                if (hosts.ItemHeight != height) hosts.ItemHeight = height;
            };
            hosts.DrawItem += (_, args) =>
            {
                bool selected = (args.State & DrawItemState.Selected) != 0;
                using var background = new SolidBrush(selected ? WorkbenchPalette.WorkSelection : WorkbenchPalette.WorkPanel);
                args.Graphics.FillRectangle(background, args.Bounds);
                if (args.Index < 0) return;
                var item = (HostItem)hosts.Items[args.Index];
                var area = Rectangle.Inflate(args.Bounds, -hosts.LogicalToDeviceUnits(8), 0);
                var (marker, tone) = MarkerFor(item.Action);
                if (selected && UiThemes.Current.GameArt) marker = "◆";
                var flags = TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter |
                    TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix;
                TextRenderer.DrawText(args.Graphics, marker, hosts.Font,
                    new Rectangle(area.X, area.Y, hosts.LogicalToDeviceUnits(18), area.Height),
                    selected ? WorkbenchPalette.WorkSelectionInk : tone, flags);
                TextRenderer.DrawText(args.Graphics, item.ToString(), hosts.Font,
                    new Rectangle(area.X + hosts.LogicalToDeviceUnits(22), area.Y,
                        area.Width - hosts.LogicalToDeviceUnits(22), area.Height),
                    selected ? WorkbenchPalette.WorkSelectionInk : WorkbenchPalette.WorkInk, flags);
                args.DrawFocusRectangle();
            };
        }
        close.Click += (_, _) => Close();
        hosts.SelectedIndexChanged += async (_, _) => { if (!busy) await Run(ShowSelected); };
        foreach (string root in roots)
        {
            var item = WorkspaceTheme.WorkMenuItem(root, async (_, _) =>
            {
                if (busy) return;
                SelectScope(root);
                await Run(ShowSelected);
            });
            item.Tag = root;
            item.ToolTipText = root;
            scopeMenu.Items.Add(item);
        }
        WorkspaceTheme.AttachMenu(scope, scopeMenu);
        string initial = roots.FirstOrDefault(path => path.Equals(currentDirectory, StringComparison.OrdinalIgnoreCase))
            ?? (roots.Length == 1 ? roots[0] : "");
        SelectScope(initial);
        copy.Click += async (_, _) => await Run(CopyManualConfig);
        pairAll.Click += async (_, _) => await Run(PairAll);
        remove.Click += async (_, _) => await Run(RemoveSelected);
        Shown += async (_, _) => await Run(() => LoadHosts(refreshStatus: true));
        FormClosing += (_, args) => { if (busy) args.Cancel = true; };
        Disposed += (_, _) => hints.Dispose();
    }

    private HostItem? Selected => hosts.SelectedItem as HostItem;

    private void SelectScope(string? root)
    {
        scopeRoot = string.IsNullOrEmpty(root) ? null : root;
        scope.Text = (scopeRoot is { Length: > 0 } name ? Path.GetFileName(name.TrimEnd('\\', '/')) : "选择签名库") + " ▾";
        foreach (ToolStripMenuItem item in scopeMenu.Items.Cast<object>().OfType<ToolStripMenuItem>())
            item.Checked = scopeRoot is not null && string.Equals(item.Tag as string, scopeRoot, StringComparison.OrdinalIgnoreCase);
        hints.SetToolTip(scope, scopeRoot ?? "选择签名库（用于限定 MCP 查询范围）");
    }

    private async Task Run(Func<Task> action)
    {
        if (busy) return;
        busy = true;
        scope.Enabled = hosts.Enabled = pairAll.Enabled = remove.Enabled = copy.Enabled = close.Enabled = false;
        try { await action(); }
        catch (Exception ex) { details.Text = ex.Message; plans.Clear(); canRemove = false; }
        finally
        {
            busy = false;
            UpdateActions();
        }
    }

    private async Task LoadHosts(bool refreshStatus = false)
    {
        string? selectedId = Selected?.Id;
        details.Text = "正在读取宿主配置…";
        plans.Clear();
        statuses.Clear();
        copyKinds.Clear();
        canRemove = false;
        var result = (JsonElement)await controller.Call("hostStatuses", new { refresh = refreshStatus });
        hosts.Items.Clear();
        foreach (var status in result.GetProperty("hosts").EnumerateArray())
        {
            var item = status.GetProperty("host");
            string id = item.GetProperty("id").GetString()!;
            string name = item.GetProperty("name").GetString()!;
            bool configurable = item.GetProperty("configurable").GetBoolean();
            bool lookupRoot = status.TryGetProperty("lookupRootScoped", out var lookup) && lookup.ValueKind == JsonValueKind.True;
            statuses[id] = status;
            try
            {
                var format = (JsonElement)await controller.Call("hostConfigFormat", new { id });
                if (format.ValueKind == JsonValueKind.Object)
                    copyKinds[id] = format.TryGetProperty("kind", out var kind) ? kind.GetString() ?? "json" : "json";
            }
            catch { /* hosts without a copyable configuration have no format entry */ }
            if (lookupRoot && status.TryGetProperty("lookupRoot", out var savedRoot) && savedRoot.GetString() is { } root
                && scopeRoots.Any(path => path.Equals(root, StringComparison.OrdinalIgnoreCase)))
                SelectScope(root);
            int index = hosts.Items.Add(new HostItem(id, name, configurable,
                status.GetProperty("action").GetString(), lookupRoot, NeedsInstructionFor(status)));
            if (id == selectedId) hosts.SelectedIndex = index;
        }
        if (hosts.Items.Count == 0) { details.Text = "未发现已知宿主。"; UpdateActions(); return; }
        if (hosts.SelectedIndex < 0) hosts.SelectedIndex = 0;
        await ShowSelected();
    }

    private static string StateLabel(string? action, bool lookupRootScoped) => action switch {
        "managed" => lookupRootScoped ? "已写入" : "已配置", "install" or "select-root" => "未配置", "update" => "待更新",
        "repair-missing" => "待修复", "external" => "已配置（外部）", "conflict" => "配置冲突",
        "error" => "检查失败", _ => "手动接入"
    };

    private static (string Marker, Color Tone) MarkerFor(string? action) => action switch
    {
        "managed" or "external" => ("✓", WorkbenchPalette.WorkMint),
        "install" or "select-root" or "update" or "repair-missing" => ("●", WorkbenchPalette.WorkCoral),
        "conflict" or "error" => ("!", WorkbenchPalette.WorkCoral),
        _ => ("·", WorkbenchPalette.WorkMuted)
    };

    private bool Pairable(HostItem host) => host.Configurable
        && (!host.LookupRoot || scopeRoot is string)
        && (CanApply(host.Action) || (host.LookupRoot && host.Action == "select-root") || host.NeedsInstruction);

    private static string Summary(List<HostItem> items, int pending)
    {
        int paired = items.Count(host => host.Action is "managed" or "external");
        int manual = items.Count(host => !host.Configurable || host.Action == "manual");
        string text = $"{paired} 已配置 · {pending} 待写入 · {manual} 手动";
        if (pending == 0 && items.Any(host => host.LookupRoot && host.Action == "select-root"))
            text += " · 选择签名库";
        return text;
    }

    private void UpdateActions()
    {
        var items = hosts.Items.Cast<HostItem>().ToList();
        var selected = Selected;
        int pending = items.Count(Pairable);
        pairAll.Enabled = !busy && pending > 0;
        pairAll.Text = pending > 0 ? $"写入 MCP（{pending}）" : "写入 MCP";
        remove.Enabled = !busy && canRemove;
        close.Enabled = !busy;
        scope.Enabled = !busy;
        hosts.Enabled = !busy;
        bool canCopy = selected is not null
            && copyKinds.TryGetValue(selected.Id, out var kind)
            && (kind != "codex-cli" || scopeRoot is string);
        copy.Enabled = !busy && canCopy;
        hints.SetToolTip(copy, canCopy ? "复制所选宿主的 MCP 配置"
            : selected is null ? "先选择要配置的宿主"
            : copyKinds.TryGetValue(selected.Id, out var formatKind) && formatKind == "codex-cli" && scopeRoot is not string
                ? "先选择签名库，再复制 Codex 注册命令"
            : "该宿主没有可复制的 JSON/CLI 配置，请按详情手动设置");
        summary.Text = Summary(items, pending);
    }

    private async Task ShowSelected()
    {
        plans.Clear();
        canRemove = false;
        if (Selected is not { } host)
        {
            details.Text = "选择一个宿主。";
            UpdateActions();
            return;
        }
        if (!statuses.TryGetValue(host.Id, out var status))
        {
            details.Text = $"{host.Name} · 无状态";
            UpdateActions();
            return;
        }
        var action = status.GetProperty("action").GetString();
        canRemove = action is "managed" or "update" or "repair-missing";
        var lines = new List<string> { $"{host.Name} · {StateLabel(action, host.LookupRoot)}" };
        if (status.TryGetProperty("host", out var info))
        {
            string mode = info.GetProperty("mode").GetString() switch
            {
                "tool-call" => "MCP",
                "transparent-structured-files" => "钩子",
                _ => "手动"
            };
            lines.Add("方式　" + mode);
            if (info.TryGetProperty("configPath", out var file)) lines.Add("配置　" + file.GetString());
        }
        if (status.TryGetProperty("instruction", out var instruction) && instruction.ValueKind == JsonValueKind.Object)
        {
            string? instructionAction = instruction.TryGetProperty("action", out var value) ? value.GetString() : null;
            bool present = instruction.TryGetProperty("present", out var presentValue) && presentValue.ValueKind == JsonValueKind.True;
            string label = InstructionLabel(instructionAction, present);
            if (NeedsInstructionFor(status)) label += " · 点「写入 MCP」补写";
            lines.Add("指令　" + label);
        }
        else lines.Add("指令　未知");
        var warnings = status.TryGetProperty("warnings", out var warningList) && warningList.ValueKind == JsonValueKind.Array
            ? warningList.EnumerateArray().Select(x => x.GetString() ?? "").Where(x => x.Length > 0).ToList()
            : [];
        if (warnings.Count > 0) lines.AddRange(warnings.Select(w => "警告　" + w));
        details.Lines = lines.ToArray();
        UpdateActions();
    }

    private async Task Inspect()
    {
        plans.Clear();
        details.Text = "正在检查配置…";
        var lines = new List<string>();
        foreach (var host in hosts.Items.Cast<HostItem>().Where(host => !host.LookupRoot || scopeRoot is string))
        {
            JsonElement result;
            try { result = (JsonElement)await controller.Call("hostPreview", new {
                id = host.Id, lookupRoot = host.LookupRoot ? scopeRoot : null
            }); }
            catch (Exception ex) { lines.Add($"{host.Name} · {ex.Message}"); continue; }
            var info = result.GetProperty("host");
            var action = result.GetProperty("action").GetString();
            var state = StateLabel(action, host.LookupRoot);
            var version = info.TryGetProperty("version", out var v) ? v.GetString() : "";
            var mode = info.GetProperty("mode").GetString() switch {
                "tool-call" => "MCP 工具调用", "transparent-structured-files" => "结构化路径映射", _ => "手动接入"
            };
            lines.Add($"• {host.Name} {version} · {state} · {mode}");
            lines.AddRange(result.GetProperty("warnings").EnumerateArray().Select(x => x.GetString() ?? ""));
            bool instructionOnly = host.NeedsInstruction && action == "managed";
            if (host.Configurable && (CanApply(action) || instructionOnly))
            {
                plans.Add(result);
                if (instructionOnly)
                {
                    lines.Add("仅补写全局指令，不改 MCP 配置。");
                }
                else if (host.LookupRoot)
                {
                    lines.Add("查询目录　" + result.GetProperty("lookupRoot").GetString());
                    lines.Add("写入位置　" + info.GetProperty("configPath").GetString());
                    lines.Add("只提供签名查询和路径验证；需在宿主内确认工具可用。已加入本轮写入。");
                }
                else lines.Add(JsonSerializer.Serialize(result.GetProperty("changes"), AppPaths.Json));
            }
            lines.Add("");
        }
        details.Text = string.Join("\r\n", lines);
    }

    private async Task PairAll()
    {
        await Inspect();
        if (plans.Count == 0)
        {
            string hint = hosts.Items.Cast<HostItem>().Any(host => host.LookupRoot && host.Action == "select-root")
                ? "先选签名库。\r\n\r\n"
                : "无需写入。\r\n\r\n";
            details.Text = hint + details.Text;
            return;
        }
        await InstallSelected();
    }

    private async Task InstallSelected()
    {
        if (plans.Count == 0) return;
        int written = 0, instructed = 0;
        var results = new List<string>();
        foreach (var plan in plans)
        {
            var host = plan.GetProperty("host");
            string? id = host.GetProperty("id").GetString();
            string? name = host.GetProperty("name").GetString();
            bool lookupScoped = plan.TryGetProperty("lookupRoot", out _);
            details.Text = $"正在处理 {name} 的配置…";
            try
            {
                string? lookupRoot = plan.TryGetProperty("lookupRoot", out var root) ? root.GetString() : null;
                var installed = await controller.Call("hostInstall", new { id, lookupRoot, previewId = plan.GetProperty("planId").GetString() });
                bool unchanged = installed is JsonElement element && element.TryGetProperty("unchanged", out var flag) && flag.ValueKind == JsonValueKind.True;
                string? instructionAction = installed is JsonElement detailsElement
                    && detailsElement.TryGetProperty("instruction", out var instruction) && instruction.ValueKind == JsonValueKind.Object
                    && instruction.TryGetProperty("action", out var action) ? action.GetString() : null;
                if (unchanged) results.Add(instructionAction == "installed" ? $"{name} · 已补写指令" : $"{name} · 已是最新");
                else { results.Add(lookupScoped ? $"{name} · 已写入" : $"{name} · 已配置"); written++; }
                if (instructionAction == "installed") instructed++;
                AppendWarnings(installed, results);
            }
            catch (Exception ex) { results.Add($"{name} · {ex.Message}"); }
        }
        string header = written == plans.Count ? $"已写入 {plans.Count} 项"
            : written == 0 && instructed > 0 ? $"已补写指令 {instructed} 项"
            : $"已处理 {plans.Count} 项";
        results.Insert(0, header);
        await LoadHosts(true);
        details.Text = string.Join("\r\n", results) + "\r\n\r\n" + details.Text;
    }

    private async Task RemoveSelected()
    {
        if (Selected is not { } host) return;
        if (!WorkspaceTheme.Confirm(this, "移除 MCP 配置", $"将从 {host.Name} 移除 SemantiPath 写入的配置。",
            "移除配置", "取消")) return;
        details.Text = $"正在移除 {host.Name} 的 MCP 配置…";
        var removed = await controller.Call("hostRemove", new { id = host.Id });
        await LoadHosts(true);
        var lines = new List<string> { "已移除配置。" };
        AppendWarnings(removed, lines);
        details.Text = string.Join("\r\n", lines) + "\r\n\r\n" + details.Text;
    }

    private static void AppendWarnings(object? result, List<string> lines)
    {
        if (result is JsonElement element && element.ValueKind == JsonValueKind.Object &&
            element.TryGetProperty("warnings", out var warnings) && warnings.ValueKind == JsonValueKind.Array)
        {
            foreach (var warning in warnings.EnumerateArray())
                if (warning.ValueKind == JsonValueKind.String)
                    lines.Add("警告: " + warning.GetString());
        }
    }

    private async Task CopyManualConfig()
    {
        string id = Selected?.Id ?? "";
        var result = (JsonElement)await controller.Call("hostConfigFormat", new { id });
        if (result.ValueKind != JsonValueKind.Object)
            throw new IOException("该宿主没有可复制的 MCP 配置格式。");
        string kind = result.TryGetProperty("kind", out var formatKind) ? formatKind.GetString() ?? "json" : "json";
        if (kind == "codex-cli")
        {
            if (scopeRoot is not string lookupRoot || !Directory.Exists(lookupRoot))
                throw new IOException("请选择一个可用的签名库。");
            string node = Path.Combine(AppPaths.Base, "runtime", "node.exe");
            string server = Path.Combine(AppPaths.Base, "app", "src", "mcp", "server.js");
            if (!File.Exists(node) || !File.Exists(server))
                throw new IOException("Node 或 MCP 启动文件不存在，请检查 SemantiPath 安装目录。");

            string registration = "codex mcp add semantipath --env " + PowerShellQuote("SEMANTIPATH_HOME=" + AppPaths.Data)
                + " -- " + PowerShellQuote(node) + " " + PowerShellQuote(server) + " --lookup-root " + PowerShellQuote(lookupRoot);
            string command = "& {\r\n"
                + "  $spCodexServers = codex mcp list --json\r\n"
                + "  if ($LASTEXITCODE -ne 0) { throw '无法读取 Codex MCP 配置' }\r\n"
                + "  if (($spCodexServers | ConvertFrom-Json -ErrorAction Stop).name -contains 'semantipath') { throw '已存在 semantipath，请先检查现有配置' }\r\n"
                + "  " + registration + "\r\n"
                + "  if ($LASTEXITCODE -eq 0) { codex mcp list }\r\n"
                + "}";
            Clipboard.SetText(command);
            details.Text = "已复制命令。在 PowerShell 执行后重开 Codex。\r\n\r\n"
                + command + "\r\n\r\n" + details.Text;
            return;
        }
        string key = result.TryGetProperty("key", out var formatKey) ? formatKey.GetString() ?? "mcpServers" : "mcpServers";
        var entry = new JsonObject
        {
            ["type"] = "stdio",
            ["command"] = Path.Combine(AppPaths.Base, "runtime", "node.exe"),
            ["args"] = new JsonArray(Path.Combine(AppPaths.Base, "app", "src", "mcp", "server.js")),
            ["env"] = new JsonObject
            {
                ["SEMANTIPATH_APP"] = Path.Combine(AppPaths.Base, "SemantiPath.exe"),
                ["SEMANTIPATH_HOME"] = AppPaths.Data,
            },
        };
        if (result.TryGetProperty("extra", out var extra) && extra.ValueKind == JsonValueKind.Object)
            foreach (var field in extra.EnumerateObject())
                entry[field.Name] = JsonValue.Create(field.Value);
        var root = new JsonObject { [key] = new JsonObject { ["semantipath"] = entry } };
        Clipboard.SetText(root.ToJsonString(AppPaths.Json));
        details.Text = $"已复制 {key} 配置，粘贴到 {Selected?.Name} 后刷新连接器。\r\n\r\n" + details.Text;
    }

    private static string PowerShellQuote(string value) =>
        "'" + value.Replace("'", "''").Replace("‘", "‘‘").Replace("’", "’’")
            .Replace("‚", "‚‚").Replace("‛", "‛‛") + "'";
}
