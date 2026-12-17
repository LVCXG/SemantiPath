using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using static SemantiPath.WorkbenchPalette;

namespace SemantiPath;

internal static class WorkspaceTheme
{
    internal static Icon LauncherIcon { get; } = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;

    private static int Px(Control control, int value) => Math.Max(1, (int)Math.Round(value * control.DeviceDpi / 96.0));

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    [DllImport("uxtheme.dll", CharSet = CharSet.Unicode)]
    private static extern int SetWindowTheme(IntPtr window, string? subApp, string? subIdList);

    internal static void DarkenScrollbars(Control control)
    {
        if (!OperatingSystem.IsWindows() || SystemInformation.HighContrast || !UiThemes.Current.Dark) return;
        void Apply()
        {
            if (control.IsHandleCreated) SetWindowTheme(control.Handle, "DarkMode_Explorer", null);
        }
        if (control.IsHandleCreated) Apply();
        else control.HandleCreated += (_, _) => Apply();
    }

    internal static void MatchCaption(Form form)
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000) || SystemInformation.HighContrast) return;
        void Set(int attribute, int value) => DwmSetWindowAttribute(form.Handle, attribute, ref value, sizeof(int));
        Set(20, UiThemes.Current.Dark ? 1 : 0); // DWMWA_USE_IMMERSIVE_DARK_MODE
        Set(34, ColorTranslator.ToWin32(WorkLine)); // DWMWA_BORDER_COLOR
        Set(35, ColorTranslator.ToWin32(WorkHeader)); // DWMWA_CAPTION_COLOR
        Set(36, ColorTranslator.ToWin32(WorkInk)); // DWMWA_TEXT_COLOR
    }

    internal static ContextMenuStrip WorkMenu(bool checkMargin = false) => new()
    {
        BackColor = WorkHeader, ForeColor = WorkInk, ShowImageMargin = false, ShowCheckMargin = checkMargin,
        Padding = new Padding(6), Font = new Font("Microsoft YaHei UI", 10.5f), MinimumSize = new Size(196, 0),
        Renderer = SystemInformation.HighContrast ? new ToolStripSystemRenderer() : new WorkMenuRenderer(),
    };

    internal static ToolStripMenuItem WorkMenuItem(string text, EventHandler? click = null) => new(text.Replace("&", "&&"), null, click)
    {
        AutoSize = true, ForeColor = WorkInk, Padding = new Padding(8, 7, 16, 7),
    };

    internal static ToolStripSeparator WorkMenuSeparator() => new() { Margin = new Padding(6, 5, 6, 5) };

    internal static void AttachMenu(Button button, ContextMenuStrip menu)
    {
        button.Click += (_, _) =>
        {
            menu.MinimumSize = new Size(Math.Max(menu.MinimumSize.Width, button.Width), 0);
            menu.Show(button, new Point(0, button.Height + Px(button, 1)));
        };
        menu.Opened += (_, _) => Expand(true);
        menu.Closed += (_, _) => Expand(false);
        button.Disposed += (_, _) => menu.Dispose();
        void Expand(bool value)
        {
            if (button is WorkButton workButton) { workButton.Expanded = value; button.Invalidate(); }
        }
    }

    private sealed class WorkMenuRenderer : ToolStripProfessionalRenderer
    {
        public WorkMenuRenderer() : base(new MenuColors()) { RoundedEdges = false; }

        private static int Px(ToolStripItem item) => Math.Max(1, (int)Math.Round((item.Owner?.DeviceDpi ?? 96) / 96.0));
        private static int Px(Control control) => Math.Max(1, (int)Math.Round(control.DeviceDpi / 96.0));

        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
        {
            using var fill = new SolidBrush(WorkHeader);
            e.Graphics.FillRectangle(fill, e.AffectedBounds);
        }

        protected override void OnRenderImageMargin(ToolStripRenderEventArgs e)
        {
            using var fill = new SolidBrush(WorkHeader);
            e.Graphics.FillRectangle(fill, e.AffectedBounds);
        }

        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
        {
            int px = Px(e.ToolStrip);
            var bounds = new Rectangle(0, 0, Math.Max(1, e.ToolStrip.Width - 1), Math.Max(1, e.ToolStrip.Height - 1));
            using var pen = new Pen(WorkLine, px);
            e.Graphics.DrawRectangle(pen, bounds);
        }

        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            if (!e.Item.Enabled || (!e.Item.Selected && !e.Item.Pressed)) return;
            var graphics = e.Graphics;
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            int px = Px(e.Item);
            var bounds = new Rectangle(4 * px, px, Math.Max(1, e.Item.Width - 8 * px), Math.Max(1, e.Item.Height - 2 * px));
            using var path = WorkbenchPalette.CardPath(bounds, 5 * px);
            using var fill = new SolidBrush(e.Item.Pressed ? WorkPanelAlt : WorkBerry);
            graphics.FillPath(fill, path);
        }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            e.TextColor = e.Item.Enabled ? WorkInk : WorkMuted;
            base.OnRenderItemText(e);
        }

        protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e)
        {
            var graphics = e.Graphics;
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            int px = Px(e.Item);
            var mark = e.ImageRectangle;
            if (mark.Width <= 0 || mark.Height <= 0)
                mark = new Rectangle(0, 0, 26 * px, e.Item.Height);
            else
                mark = new Rectangle(mark.Left - 6 * px, 0, mark.Width + 12 * px, e.Item.Height);
            float cx = mark.Left + mark.Width / 2f, cy = mark.Top + mark.Height / 2f;
            float s = 5.4f * px;
            using var pen = new Pen(e.Item.Selected ? WorkInk : WorkCoral, Math.Max(1.8f, 1.9f * px))
            {
                StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round,
            };
            graphics.DrawLines(pen, [
                new PointF(cx - s, cy + 0.3f * px),
                new PointF(cx - s * 0.26f, cy + s * 0.72f),
                new PointF(cx + s, cy - s * 0.68f),
            ]);
        }

        protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
        {
            if (e.Vertical) { base.OnRenderSeparator(e); return; }
            int px = Px(e.Item);
            int y = e.Item.Height / 2;
            using var pen = new Pen(WorkLine, px);
            e.Graphics.DrawLine(pen, 10 * px, y, Math.Max(10 * px, e.Item.Width - 10 * px), y);
        }
    }

    private sealed class MenuColors : ProfessionalColorTable
    {
        public override Color ToolStripDropDownBackground => WorkHeader;
        public override Color MenuBorder => WorkLine;
        public override Color MenuItemBorder => WorkCoral;
        public override Color MenuItemSelected => WorkBerry;
        public override Color MenuItemSelectedGradientBegin => WorkBerry;
        public override Color MenuItemSelectedGradientEnd => WorkBerry;
        public override Color ImageMarginGradientBegin => WorkHeader;
        public override Color ImageMarginGradientMiddle => WorkHeader;
        public override Color ImageMarginGradientEnd => WorkHeader;
        public override Color CheckBackground => UiThemes.Current.GameArt ? WorkMint : WorkBerry;
        public override Color CheckSelectedBackground => UiThemes.Current.GameArt ? WorkMint : WorkBerry;
        public override Color SeparatorDark => WorkLine;
        public override Color SeparatorLight => WorkHeader;
    }

    internal static Panel InputFrame(TextBox input, int height, string? shortcut = null)
    {
        var frame = new Panel { Dock = DockStyle.Top, Height = height, BackColor = WorkShade,
            Padding = new Padding(13, input.Multiline ? 8 : 10, 13, 8), Margin = Padding.Empty };
        input.BorderStyle = BorderStyle.None;
        input.BackColor = WorkShade;
        input.ForeColor = WorkInk;
        input.Margin = Padding.Empty;
        if (shortcut != null)
        {
            frame.Controls.Add(new Label { Text = shortcut, Dock = DockStyle.Right, Width = 56,
                Font = new Font("Consolas", 8.5f), TextAlign = ContentAlignment.TopRight, ForeColor = WorkMuted });
        }
        input.Dock = DockStyle.Fill;
        frame.Controls.Add(input);
        if (shortcut != null) input.SendToBack();
        input.Enter += (_, _) => frame.Invalidate();
        input.Leave += (_, _) => frame.Invalidate();
        frame.Click += (_, _) => input.Focus();
        frame.Paint += (_, e) =>
        {
            int px = Px(frame, 1);
            using var edge = new Pen(input.Focused ? WorkCoral : WorkLine, input.Focused ? px * 2 : px);
            e.Graphics.DrawRectangle(edge, 0, 0, frame.Width - 1, frame.Height - 1);
            if (WorkbenchPalette.Minimal) return;
            using var inner = new Pen(Color.FromArgb(42, WorkInk));
            e.Graphics.DrawLine(inner, px + 2, 1, frame.Width - px - 3, 1);
        };
        return frame;
    }

    internal static void Border(Control control, Color? top = null, Color? left = null)
    {
        control.Paint += (_, e) =>
        {
            int px = Px(control, 1);
            bool minimal = WorkbenchPalette.Minimal;
            int bar = minimal ? px : Math.Max(2, px * 2);
            using var pen = new Pen(WorkLine, px);
            e.Graphics.DrawRectangle(pen, 0, 0, control.Width - 1, control.Height - 1);
            if (top is { } topColor)
            {
                if (WorkbenchPalette.GameArt && WorkbenchPalette.HasGradient)
                {
                    WorkbenchPalette.FillTriGradient(e.Graphics, new Rectangle(0, 0, control.Width, bar));
                }
                else
                {
                    using var accent = new SolidBrush(topColor);
                    e.Graphics.FillRectangle(accent, 0, 0, control.Width, bar);
                }
            }
            if (left is { } leftColor)
            {
                using var accent = new SolidBrush(leftColor);
                e.Graphics.FillRectangle(accent, 0, 0, bar, control.Height);
            }
            if (minimal) return;
            // Small pixel corner marks echo the game's chipped card frame.
            int mark = Px(control, 7);
            using var corner = new Pen(top ?? left ?? WorkLine, px);
            e.Graphics.DrawLines(corner, [new Point(control.Width - mark, control.Height - 1), new Point(control.Width - 1, control.Height - 1),
                new Point(control.Width - 1, control.Height - mark)]);
        };
    }

    internal static Control DialogHeading(Form owner, string title, string description, Color? accent = null)
    {
        var header = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1,
            BackColor = WorkPanel, Padding = new Padding(22, 12, 16, 12), Margin = new Padding(0, 0, 0, 14) };
        var heading = new Label { Text = WorkbenchPalette.HeadingPrefix + title, AutoSize = true, Dock = DockStyle.Fill,
            Font = new Font(owner.Font.FontFamily, 14, FontStyle.Bold), ForeColor = WorkInk };
        heading.Disposed += (_, _) => heading.Font.Dispose();
        header.Controls.Add(heading, 0, 0);
        header.Controls.Add(new Label { Text = description, AutoSize = true, Dock = DockStyle.Fill,
            ForeColor = WorkMuted, Margin = new Padding(0, 2, 0, 0) }, 0, 1);
        Border(header, left: accent ?? WorkCoral);
        return header;
    }

    internal static bool Confirm(Form owner, string title, string description, string action, string cancelLabel)
    {
        using var dialog = new Form { Text = title, ClientSize = new Size(532, 190), Font = owner.Font,
            Padding = new Padding(18), StartPosition = FormStartPosition.CenterParent };
        var confirm = new WorkButton { Text = action, AutoSize = true, DialogResult = DialogResult.Yes };
        var cancel = new WorkButton { Text = cancelLabel, AutoSize = true, DialogResult = DialogResult.Cancel };
        var actions = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, FlowDirection = FlowDirection.RightToLeft };
        actions.Controls.AddRange([confirm, cancel]);
        dialog.Controls.Add(DialogHeading(dialog, title, description));
        dialog.Controls.Add(actions);
        ThemeDialog(dialog, confirm, cancel);
        dialog.FormBorderStyle = FormBorderStyle.FixedDialog;
        dialog.AcceptButton = cancel;
        dialog.ActiveControl = cancel;
        return dialog.ShowDialog(owner) == DialogResult.Yes;
    }

    internal static void ThemeDialog(Form form, Button? primary = null, Button? close = null)
    {
        form.Icon = LauncherIcon;
        form.AutoScaleDimensions = new SizeF(96, 96);
        form.AutoScaleMode = AutoScaleMode.Dpi;
        form.BackColor = WorkCanvas;
        form.ForeColor = WorkInk;
        form.FormBorderStyle = FormBorderStyle.Sizable;
        form.MinimizeBox = false;
        form.MaximizeBox = false;
        form.ShowInTaskbar = false;
        form.HandleCreated += (_, _) => MatchCaption(form);
        if (close != null) form.CancelButton = close;
        void Apply(Control parent)
        {
            foreach (Control child in parent.Controls)
            {
                switch (child)
                {
                    case WorkCheckBox:
                        break;
                    case CheckBox check:
                        check.ForeColor = WorkInk;
                        check.BackColor = WorkCanvas;
                        check.FlatStyle = FlatStyle.Flat;
                        break;
                    case Button button:
                        StyleWorkButton(button, button == primary ? WorkCoral : null);
                        button.MinimumSize = new Size(Math.Max(72, button.MinimumSize.Width), Math.Max(40, button.MinimumSize.Height));
                        button.Padding = new Padding(12, 3, 12, 3);
                        if (button is WorkButton work) work.Accent = button == primary ? WorkCoral : null;
                        break;
                    case TextBox input:
                        StyleWorkInput(input);
                        input.BackColor = input.ReadOnly ? WorkPanel : WorkShade;
                        DarkenScrollbars(input);
                        break;
                    case RichTextBox rich:
                        rich.BackColor = WorkPanel;
                        rich.ForeColor = WorkInk;
                        rich.BorderStyle = BorderStyle.None;
                        DarkenScrollbars(rich);
                        break;
                    case ListBox listBox:
                        listBox.BackColor = WorkPanel;
                        listBox.ForeColor = WorkInk;
                        listBox.BorderStyle = BorderStyle.None;
                        DarkenScrollbars(listBox);
                        break;
                    case ListView list:
                        list.BackColor = WorkPanel;
                        list.ForeColor = WorkInk;
                        list.BorderStyle = BorderStyle.None;
                        DarkenScrollbars(list);
                        break;
                }
                Apply(child);
            }
        }
        Apply(form);
        form.Load += (_, _) =>
        {
            var area = Screen.FromControl(form).WorkingArea;
            var minimum = form.MinimumSize;
            form.MinimumSize = new Size(Math.Min(minimum.Width, area.Width), Math.Min(minimum.Height, area.Height));
            form.Size = new Size(Math.Min(form.Width, area.Width), Math.Min(form.Height, area.Height));
        };
    }
}
