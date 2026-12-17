using System.Text.Json;

namespace SemantiPath;

internal sealed class MaterialPreviewDialog : Form
{
    private readonly Controller controller;
    private readonly string target;
    private readonly TextBox preview = new() { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true,
        ScrollBars = ScrollBars.Both, WordWrap = false, Font = new Font("Consolas", 9.5f) };
    private readonly WorkCheckBox consent = new() { Text = "我已检查上方材料，同意复制到剪贴板，再手动粘贴给 AI。" };
    private readonly Label status = new() { AutoSize = true, Dock = DockStyle.Fill, ForeColor = WorkbenchPalette.WorkMuted };
    private readonly WorkButton includeBody = new() { Text = "预览所选文件正文", AutoSize = true };
    private readonly WorkButton copy = new() { Text = "复制已审核材料", AutoSize = true, Enabled = false };
    private readonly WorkButton close = new() { Text = "关闭", AccessibleName = "Close material preview", AutoSize = true };
    private bool loaded;
    private bool busy;
    private JsonElement material;
    private string[] contentPaths = [];

    internal MaterialPreviewDialog(Controller controller, string target)
    {
        this.controller = controller; this.target = target;
        Text = "AI 签名建议素材预览";
        Size = new Size(910, 650); MinimumSize = new Size(700, 460);
        StartPosition = FormStartPosition.CenterParent; Font = new Font("Microsoft YaHei UI", 9.5f);
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(14), ColumnCount = 1, RowCount = 3 };
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize)); layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.Controls.Add(WorkspaceTheme.DialogHeading(this, "签名素材预览",
            "默认使用名称、类型、目录关系和项目说明。确认后可复制给 AI。"), 0, 0);
        var previewFrame = new Panel { Dock = DockStyle.Fill, Padding = new Padding(1), BackColor = WorkbenchPalette.WorkLine };
        previewFrame.Controls.Add(preview);
        layout.Controls.Add(previewFrame, 0, 1);
        var footer = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, RowCount = 3 };
        footer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        footer.RowStyles.Add(new RowStyle(SizeType.AutoSize)); footer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        var controls = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = true, Padding = new Padding(0, 4, 0, 4) };
        controls.Controls.AddRange([includeBody, copy, close]);
        close.Click += (_, _) => Close();
        footer.Controls.Add(consent, 0, 0); footer.Controls.Add(controls, 0, 1); footer.Controls.Add(status, 0, 2);
        layout.Controls.Add(footer, 0, 2); Controls.Add(layout);
        WorkspaceTheme.ThemeDialog(this, copy, close);
        includeBody.Visible = File.Exists(target);
        consent.Enabled = false;
        includeBody.Click += async (_, _) => await LoadMaterial(true);
        copy.Click += (_, _) => CopyReviewedMaterial();
        consent.CheckedChanged += (_, _) => copy.Enabled = loaded && consent.Checked;
        Shown += async (_, _) => await LoadMaterial(false);
        FormClosing += (_, args) => { if (busy) args.Cancel = true; };
    }

    private async Task LoadMaterial(bool includeContent)
    {
        busy = true; close.Enabled = false; includeBody.Enabled = false; copy.Enabled = false;
        loaded = false; consent.Checked = false; consent.Enabled = false;
        status.Text = "";
        preview.Text = "正在准备预览…";
        try
        {
            object request = includeContent
                ? new { path = target, includeContentPaths = new[] { target } }
                : new { path = target };
            material = (JsonElement)await controller.CallLocal("propose", request);
            contentPaths = includeContent ? [target] : [];
            preview.Text = JsonSerializer.Serialize(material, AppPaths.Json);
            loaded = true;
            consent.Enabled = true;
            status.ForeColor = WorkbenchPalette.WorkMuted;
            status.Text = includeContent ? "预览已包含所选文件的正文。请检查材料，再决定是否复制。" : "预览已准备好。";
        }
        catch (Exception ex) { preview.Text = ex.Message; }
        finally { busy = false; close.Enabled = true; includeBody.Enabled = File.Exists(target); }
    }

    private void CopyReviewedMaterial()
    {
        if (!loaded || !consent.Checked) return;
        try
        {
            var candidate = new Dictionary<string, object?> {
                ["path"] = material.GetProperty("path").GetString(),
                ["expectedIdentity"] = material.GetProperty("identity"),
                ["expectedMaterialHash"] = material.GetProperty("materialHash").GetString(),
                ["contentPaths"] = contentPaths,
                ["signature"] = "请填写基于材料的单行用途说明",
                ["titles"] = new { zh = "请填写简短中文名称", en = "Short English name" },
                ["aliases"] = Array.Empty<string>(),
            };
            if (material.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String) candidate["expectedId"] = id.GetString();
            var example = JsonSerializer.Serialize(new { candidates = new[] { candidate } }, AppPaths.Json);
            var payload = "基于以下已审核材料提出签名候选。只返回 JSON，不要运行命令、写清单、调用 sp_sign 或更改真实文件。" +
                "保留 path、expectedIdentity、expectedMaterialHash、contentPaths、expectedId 原值；只修改 signature、titles、aliases。" +
                "名称与别名必须是单行单层名称。候选需用户在 SemantiPath 中校验、选择并确认后才会保存。\r\n\r\n返回格式：\r\n" +
                example + "\r\n\r\n已审核材料：\r\n" + preview.Text;
            Clipboard.SetText(payload);
            status.ForeColor = WorkbenchPalette.WorkMint;
            status.Text = "已复制。粘贴给 AI 后，请到右上角「⋯」→「审核候选签名」核对返回的 JSON。";
        }
        catch (Exception ex) { status.ForeColor = WorkbenchPalette.WorkError; status.Text = "复制失败：" + ex.Message; }
    }
}
