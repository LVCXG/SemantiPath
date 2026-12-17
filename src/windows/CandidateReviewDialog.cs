using System.Drawing.Drawing2D;
using System.Text.Json;

namespace SemantiPath;

internal sealed class CandidateReviewDialog : Form
{
    private readonly Controller controller;
    private readonly Font gridFont = new("Microsoft YaHei UI", 10f);
    private readonly Font headerFont = new("Microsoft YaHei UI", 10f, FontStyle.Bold);
    private readonly TextBox input = new() { Dock = DockStyle.Fill, Multiline = true, ScrollBars = ScrollBars.Both,
        WordWrap = false, Font = new Font("Consolas", 9.5f), AccessibleName = "Candidate JSON" };
    private readonly Label inputHint = new()
    {
        Text = "在此粘贴候选 JSON，或点击“载入 JSON 文件”；校验后再勾选要保存的候选。",
        Dock = DockStyle.Top, Height = 30, TextAlign = ContentAlignment.MiddleLeft,
        Padding = new Padding(10, 4, 8, 0), BackColor = WorkbenchPalette.WorkShade,
        ForeColor = WorkbenchPalette.WorkMuted, Margin = Padding.Empty,
    };
    private readonly DataGridView grid = new()
    {
        Dock = DockStyle.Fill, AllowUserToAddRows = false, AllowUserToDeleteRows = false, AllowUserToResizeRows = false,
        AllowUserToOrderColumns = false, ReadOnly = true, RowHeadersVisible = false, SelectionMode = DataGridViewSelectionMode.FullRowSelect,
        MultiSelect = false, BackgroundColor = WorkbenchPalette.WorkPanel, BorderStyle = BorderStyle.None,
        CellBorderStyle = DataGridViewCellBorderStyle.SingleHorizontal, GridColor = WorkbenchPalette.WorkLine,
        EnableHeadersVisualStyles = false, AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.Fill,
        AutoGenerateColumns = false, ColumnHeadersHeightSizeMode = DataGridViewColumnHeadersHeightSizeMode.DisableResizing,
        ColumnHeadersHeight = 40, RowTemplate = { Height = 38 }, AccessibleName = "Candidate preview rows",
    };
    private readonly TextBox detail = new() { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true,
        ScrollBars = ScrollBars.Vertical, Font = new Font("Microsoft YaHei UI", 9.5f), AccessibleName = "Candidate details",
        BackColor = WorkbenchPalette.WorkPanel, ForeColor = WorkbenchPalette.WorkInk, BorderStyle = BorderStyle.None };
    private readonly Label status = new() { Dock = DockStyle.Fill, AutoSize = true, ForeColor = WorkbenchPalette.WorkMuted };
    private readonly WorkCheckBox consent = new() { Text = "我已核对所选候选的名称、用途和真实路径，同意保存签名。" };
    private readonly WorkButton paste = new() { Text = "粘贴 JSON", AutoSize = true };
    private readonly WorkButton load = new() { Text = "载入 JSON 文件", AutoSize = true };
    private readonly WorkButton preview = new() { Text = "校验并预览", AutoSize = true };
    private readonly WorkButton import = new() { Text = "确认导入所选候选", AutoSize = true, Enabled = false };
    private readonly WorkButton close = new() { Text = "关闭", AccessibleName = "Close candidate review", AutoSize = true };
    private readonly RowStyle detailHeight = new(SizeType.Absolute, 0);
    private JsonElement document;
    private bool hasPreview;
    private bool busy;
    internal int ImportedCount { get; private set; }

    internal CandidateReviewDialog(Controller controller)
    {
        this.controller = controller;
        Text = "审核 AI 签名候选"; Size = new Size(1120, 790); MinimumSize = new Size(880, 650);
        StartPosition = FormStartPosition.CenterParent; Font = new Font("Microsoft YaHei UI", 9.5f);
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(14), ColumnCount = 1, RowCount = 6 };
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 170));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); layout.RowStyles.Add(detailHeight);
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.Controls.Add(WorkspaceTheme.DialogHeading(this, "审核候选签名",
            "粘贴或打开 AI 返回的 JSON，先校验，再勾选要保存的签名。"), 0, 0);

        var inputPanel = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 2,
            BackColor = WorkbenchPalette.WorkShade, Margin = Padding.Empty };
        inputPanel.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        inputPanel.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        inputPanel.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        input.Dock = DockStyle.Fill;
        inputPanel.Controls.Add(inputHint, 0, 0);
        inputPanel.Controls.Add(input, 0, 1);
        var inputFrame = new Panel { Dock = DockStyle.Fill, Padding = new Padding(1), BackColor = WorkbenchPalette.WorkLine };
        inputFrame.Controls.Add(inputPanel);
        layout.Controls.Add(inputFrame, 0, 1);

        grid.ColumnHeadersDefaultCellStyle = new DataGridViewCellStyle
        {
            BackColor = WorkbenchPalette.WorkHeader, ForeColor = WorkbenchPalette.WorkInk,
            SelectionBackColor = WorkbenchPalette.WorkHeader, SelectionForeColor = WorkbenchPalette.WorkInk,
            Font = headerFont, Alignment = DataGridViewContentAlignment.MiddleLeft, Padding = new Padding(6, 0, 4, 0),
        };
        grid.DefaultCellStyle = new DataGridViewCellStyle
        {
            BackColor = WorkbenchPalette.WorkPanel, ForeColor = WorkbenchPalette.WorkInk,
            SelectionBackColor = WorkbenchPalette.WorkBerrySoft, SelectionForeColor = WorkbenchPalette.WorkInk,
            Font = gridFont, Padding = new Padding(6, 0, 4, 0),
        };
        grid.AlternatingRowsDefaultCellStyle = new DataGridViewCellStyle
        {
            BackColor = WorkbenchPalette.WorkPanelAlt, ForeColor = WorkbenchPalette.WorkInk,
            SelectionBackColor = WorkbenchPalette.WorkBerrySoft, SelectionForeColor = WorkbenchPalette.WorkInk,
        };
        var checkColumn = new DataGridViewCheckBoxColumn
        {
            Name = "select", HeaderText = "选择", FillWeight = 8, MinimumWidth = 64,
            FlatStyle = FlatStyle.Flat, SortMode = DataGridViewColumnSortMode.NotSortable,
        };
        checkColumn.HeaderCell.ToolTipText = "勾选通过校验、准备保存的候选";
        grid.Columns.Add(checkColumn);
        grid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "校验", FillWeight = 10, MinimumWidth = 84,
            SortMode = DataGridViewColumnSortMode.NotSortable });
        grid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "虚拟名称", FillWeight = 16,
            SortMode = DataGridViewColumnSortMode.NotSortable });
        grid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "用途说明", FillWeight = 21,
            SortMode = DataGridViewColumnSortMode.NotSortable });
        grid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "真实路径", FillWeight = 26,
            SortMode = DataGridViewColumnSortMode.NotSortable });
        grid.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "原因", FillWeight = 19,
            SortMode = DataGridViewColumnSortMode.NotSortable });
        foreach (DataGridViewColumn column in grid.Columns) column.HeaderCell.Style.WrapMode = DataGridViewTriState.False;
        layout.Controls.Add(grid, 0, 2);
        detail.Visible = false;
        layout.Controls.Add(detail, 0, 3);

        var footer = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = true, Padding = new Padding(0, 4, 0, 0) };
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
        grid.CellPainting += PaintCheckCell;
        grid.CellMouseClick += (_, args) =>
        {
            if (args.Button == MouseButtons.Left && args.RowIndex >= 0 && args.ColumnIndex == 0) ToggleRow(args.RowIndex);
        };
        grid.KeyDown += (_, args) =>
        {
            if (args.KeyCode == Keys.Space && grid.CurrentRow is { } row)
            {
                args.Handled = true;
                ToggleRow(row.Index);
            }
        };
        grid.SelectionChanged += (_, _) => ShowDetail();
        FormClosing += (_, args) => { if (busy) args.Cancel = true; };
        Disposed += (_, _) => { gridFont.Dispose(); headerFont.Dispose(); };
    }

    private static bool IsReady(DataGridViewRow row) =>
        row.Tag is JsonElement item && item.GetProperty("status").GetString() == "ready";

    private void ToggleRow(int rowIndex)
    {
        if (busy || rowIndex < 0 || rowIndex >= grid.Rows.Count) return;
        var row = grid.Rows[rowIndex];
        if (!IsReady(row)) { Report("不可导入的候选不能勾选，请查看原因。"); return; }
        var cell = row.Cells[0];
        cell.Value = cell.Value is not true;
        UpdateActions();
    }

    private void PaintCheckCell(object? sender, DataGridViewCellPaintingEventArgs args)
    {
        if (args.RowIndex < 0 || args.ColumnIndex != 0) return;
        var graphics = args.Graphics;
        if (graphics is null) return;
        args.PaintBackground(args.ClipBounds, true);
        var row = grid.Rows[args.RowIndex];
        bool ready = IsReady(row);
        bool check = row.Cells[0].Value is true;
        int px = Math.Max(1, LogicalToDeviceUnits(1));
        int box = LogicalToDeviceUnits(20);
        var boxRect = new Rectangle(args.CellBounds.Left + LogicalToDeviceUnits(18),
            args.CellBounds.Top + (args.CellBounds.Height - box) / 2, box, box);
        using var path = WorkbenchPalette.CardPath(boxRect, LogicalToDeviceUnits(4));
        using var fill = new SolidBrush(check ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkShade);
        using var edge = new Pen(check || ready ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkLine, px);
        graphics.FillPath(fill, path);
        graphics.DrawPath(edge, path);
        if (check)
        {
            using var mark = new Pen(WorkbenchPalette.InkOn(WorkbenchPalette.WorkCoral), Math.Max(1, LogicalToDeviceUnits(2)))
                { StartCap = LineCap.Round, EndCap = LineCap.Round };
            int left = boxRect.Left + LogicalToDeviceUnits(5), top = boxRect.Top + LogicalToDeviceUnits(5);
            graphics.DrawLines(mark, [
                new Point(left, top + box / 3), new Point(left + box / 5, top + box / 2),
                new Point(left + box / 2, top + box / 5),
            ]);
        }
        args.Handled = true;
    }

    private List<JsonElement> CheckedItems() =>
        grid.Rows.Cast<DataGridViewRow>().Where(row => row.Cells[0].Value is true)
            .Select(row => row.Tag).OfType<JsonElement>().ToList();

    private void InvalidatePreview()
    {
        hasPreview = false; consent.Checked = false; grid.Rows.Clear(); ShowDetail();
        Report(input.TextLength > 0 ? "编辑 JSON 后需要重新校验。" : "先粘贴或载入候选 JSON，再校验。");
        UpdateActions();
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
        SetBusy(true); hasPreview = false; consent.Checked = false; grid.Rows.Clear(); ShowDetail();
        Report("正在校验身份、素材和同目录名称…");
        try
        {
            using var parsed = JsonDocument.Parse(input.Text);
            document = parsed.RootElement.Clone();
            var response = JsonSerializer.SerializeToElement(await controller.CallLocal("candidatePreview", new { document }));
            foreach (var candidate in response.GetProperty("items").EnumerateArray())
            {
                var item = candidate.Clone();
                bool ready = item.GetProperty("status").GetString() == "ready";
                int index = grid.Rows.Add(false, ready ? "可导入" : "不可导入", Names(item),
                    item.GetProperty("signature").GetString() ?? "", item.GetProperty("path").GetString() ?? "",
                    item.GetProperty("reason").GetString() ?? "");
                var row = grid.Rows[index];
                row.Tag = item;
                if (!ready) row.DefaultCellStyle.ForeColor = WorkbenchPalette.WorkError;
            }
            hasPreview = true;
            Report($"共 {response.GetProperty("total").GetInt32()} 项，{response.GetProperty("readyCount").GetInt32()} 项通过。请逐项选择并核对。");
        }
        catch (Exception ex) { Report(ex.Message, true); }
        finally { SetBusy(false); }
    }

    private async Task Import()
    {
        var selectedItems = CheckedItems();
        if (!hasPreview || !consent.Checked || selectedItems.Count == 0) return;
        var selectedKeys = selectedItems.Select(item => item.GetProperty("key").GetString()!).ToArray();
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

    private static string Names(JsonElement item) =>
        string.Join("；", item.GetProperty("titles").EnumerateObject().Select(pair => pair.Name + ": " + pair.Value.GetString()));

    private void ShowDetail()
    {
        if (grid.CurrentRow?.Tag is not JsonElement item)
        {
            detail.Clear();
            detail.Visible = false;
            detailHeight.Height = 0;
            return;
        }
        detail.Text = "真实名称：" + item.GetProperty("realName").GetString() + "\r\n真实路径：" + item.GetProperty("path").GetString() +
            "\r\n虚拟名称：" + Names(item) + "\r\n用途：" + item.GetProperty("signature").GetString() +
            "\r\n别名：" + string.Join("，", item.GetProperty("aliases").EnumerateArray().Select(value => value.GetString())) +
            "\r\n校验：" + item.GetProperty("reason").GetString();
        detail.Visible = true;
        detailHeight.Height = LogicalToDeviceUnits(112);
    }

    private void SetBusy(bool value) { busy = value; UpdateActions(); }

    private void UpdateActions()
    {
        input.Enabled = grid.Enabled = paste.Enabled = load.Enabled = close.Enabled = !busy;
        preview.Enabled = !busy && input.TextLength > 0;
        consent.Enabled = !busy && hasPreview;
        import.Enabled = !busy && hasPreview && consent.Checked && CheckedItems().Count > 0;
    }

    private void Report(string message, bool error = false)
    {
        status.Text = message;
        status.ForeColor = error ? WorkbenchPalette.WorkError : WorkbenchPalette.WorkMuted;
    }
}
