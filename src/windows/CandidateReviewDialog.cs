using System.Text.Json;

namespace SemantiPath;

internal sealed class CandidateReviewDialog : Form
{
    private readonly Controller controller;
    private readonly TextBox input = new() { Dock = DockStyle.Fill, Multiline = true, ScrollBars = ScrollBars.Both,
        WordWrap = false, Font = new Font("Consolas", 9f) };
    private readonly ListView list = new() { Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true,
        CheckBoxes = true, HideSelection = false };
    private readonly TextBox detail = new() { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true,
        ScrollBars = ScrollBars.Vertical };
    private readonly Label status = new() { Dock = DockStyle.Fill, AutoSize = true };
    private readonly CheckBox consent = new() { Text = "我已核对所选候选的名称、用途和真实路径，同意保存签名。", AutoSize = true };
    private readonly WorkButton paste = new() { Text = "粘贴 JSON", AutoSize = true };
    private readonly WorkButton load = new() { Text = "载入 JSON 文件", AutoSize = true };
    private readonly WorkButton preview = new() { Text = "校验并预览", AutoSize = true };
    private readonly WorkButton import = new() { Text = "确认导入所选候选", AutoSize = true, Enabled = false };
    private readonly WorkButton close = new() { Text = "关闭", AccessibleName = "Close candidate review", AutoSize = true };
    private JsonElement document;
    private bool hasPreview;
    private bool busy;
    internal int ImportedCount { get; private set; }

    internal CandidateReviewDialog(Controller controller)
    {
        this.controller = controller;
        Text = "审核 AI 签名候选"; Size = new Size(1040, 740); MinimumSize = new Size(800, 600);
        StartPosition = FormStartPosition.CenterParent; Font = new Font("Microsoft YaHei UI", 9.5f);
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(14), ColumnCount = 1, RowCount = 6 };
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 170));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 105));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.Controls.Add(WorkspaceTheme.DialogHeading(this, "审核候选签名",
            "粘贴或打开 AI 返回的 JSON，先校验，再勾选要保存的签名。"), 0, 0);
        layout.Controls.Add(input, 0, 1);
        list.Columns.Add("校验状态", 105); list.Columns.Add("虚拟名称", 190); list.Columns.Add("用途说明", 230);
        list.Columns.Add("真实路径", 350); list.Columns.Add("原因", 300);
        layout.Controls.Add(list, 0, 2); layout.Controls.Add(detail, 0, 3);
        var footer = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = true };
        footer.Controls.AddRange([paste, load, preview, import, close]);
        var summary = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.TopDown };
        summary.Controls.Add(consent); summary.Controls.Add(status);
        layout.Controls.Add(summary, 0, 4); layout.Controls.Add(footer, 0, 5); Controls.Add(layout);
        WorkspaceTheme.ThemeDialog(this, import, close);
        paste.Click += (_, _) => { try { input.Text = Clipboard.GetText(); } catch (Exception ex) { Report(ex.Message, true); } };
        load.Click += (_, _) => LoadJson(); preview.Click += async (_, _) => await Preview();
        import.Click += async (_, _) => await Import(); close.Click += (_, _) => Close();
        input.TextChanged += (_, _) => InvalidatePreview();
        consent.CheckedChanged += (_, _) => UpdateActions();
        list.ItemCheck += (_, args) =>
        {
            if (list.Items[args.Index].Tag is JsonElement item && item.GetProperty("status").GetString() != "ready")
                args.NewValue = CheckState.Unchecked;
            if (IsHandleCreated) BeginInvoke((Action)UpdateActions);
        };
        list.SelectedIndexChanged += (_, _) => ShowDetail();
        FormClosing += (_, args) => { if (busy) args.Cancel = true; };
    }

    private void InvalidatePreview()
    {
        hasPreview = false; consent.Checked = false; list.Items.Clear(); detail.Clear();
        Report("编辑 JSON 后需要重新校验。"); UpdateActions();
    }

    private void LoadJson()
    {
        using var picker = new OpenFileDialog { Filter = "JSON 候选 (*.json)|*.json|所有文件 (*.*)|*.*", CheckFileExists = true };
        if (picker.ShowDialog(this) != DialogResult.OK) return;
        try
        {
            if (new FileInfo(picker.FileName).Length > 2 * 1024 * 1024) throw new IOException("候选文件不能超过 2 MB。");
            input.Text = File.ReadAllText(picker.FileName);
        }
        catch (Exception ex) { Report(ex.Message, true); }
    }

    private async Task Preview()
    {
        SetBusy(true); hasPreview = false; consent.Checked = false; list.Items.Clear(); detail.Clear();
        Report("正在校验身份、素材和同目录名称…");
        try
        {
            using var parsed = JsonDocument.Parse(input.Text);
            document = parsed.RootElement.Clone();
            var response = JsonSerializer.SerializeToElement(await controller.CallLocal("candidatePreview", new { document }));
            foreach (var candidate in response.GetProperty("items").EnumerateArray())
            {
                var item = candidate.Clone();
                var row = new ListViewItem(item.GetProperty("status").GetString() == "ready" ? "可导入" : "不可导入") { Tag = item };
                row.SubItems.Add(Names(item)); row.SubItems.Add(item.GetProperty("signature").GetString() ?? "");
                row.SubItems.Add(item.GetProperty("path").GetString() ?? ""); row.SubItems.Add(item.GetProperty("reason").GetString() ?? "");
                if (item.GetProperty("status").GetString() != "ready") row.ForeColor = WorkbenchPalette.WorkError;
                list.Items.Add(row);
            }
            hasPreview = true;
            Report($"共 {response.GetProperty("total").GetInt32()} 项，{response.GetProperty("readyCount").GetInt32()} 项通过。请逐项选择并核对。");
        }
        catch (Exception ex) { Report(ex.Message, true); }
        finally { SetBusy(false); }
    }

    private async Task Import()
    {
        if (!hasPreview || !consent.Checked || list.CheckedItems.Count == 0) return;
        var selectedKeys = list.CheckedItems.Cast<ListViewItem>().Select(row => ((JsonElement)row.Tag!).GetProperty("key").GetString()!).ToArray();
        if (!WorkspaceTheme.Confirm(this, "保存候选签名", $"将保存选中的 {selectedKeys.Length} 项签名。Windows 显示仍由你在工作台手动应用。",
            "保存签名", "返回审核")) return;
        SetBusy(true); Report("正在重新校验并保存…");
        try
        {
            var response = JsonSerializer.SerializeToElement(await controller.CallLocal("candidateImport", new { document, selectedKeys }));
            ImportedCount = response.GetProperty("imported").GetInt32();
            SetBusy(false); DialogResult = DialogResult.OK; Close();
        }
        catch (Exception ex) { hasPreview = false; consent.Checked = false; Report(ex.Message + " 请重新校验后再试。", true); }
        finally { SetBusy(false); }
    }

    private static string Names(JsonElement item) => string.Join("；", item.GetProperty("titles").EnumerateObject().Select(pair => pair.Name + ": " + pair.Value.GetString()));
    private void ShowDetail()
    {
        if (list.SelectedItems.Count == 0 || list.SelectedItems[0].Tag is not JsonElement item) { detail.Clear(); return; }
        detail.Text = "真实名称：" + item.GetProperty("realName").GetString() + "\r\n真实路径：" + item.GetProperty("path").GetString() +
            "\r\n虚拟名称：" + Names(item) + "\r\n用途：" + item.GetProperty("signature").GetString() +
            "\r\n别名：" + string.Join("，", item.GetProperty("aliases").EnumerateArray().Select(value => value.GetString())) +
            "\r\n校验：" + item.GetProperty("reason").GetString();
    }
    private void SetBusy(bool value) { busy = value; UpdateActions(); }
    private void UpdateActions()
    {
        input.Enabled = list.Enabled = paste.Enabled = load.Enabled = preview.Enabled = close.Enabled = !busy;
        consent.Enabled = !busy && hasPreview;
        import.Enabled = !busy && hasPreview && consent.Checked && list.CheckedItems.Count > 0;
    }
    private void Report(string message, bool error = false) { status.Text = message; status.ForeColor = error ? WorkbenchPalette.WorkError : WorkbenchPalette.WorkMuted; }
}
