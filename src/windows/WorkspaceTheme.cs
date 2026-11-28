using System.Runtime.InteropServices;
using static SemantiPath.WorkbenchPalette;

namespace SemantiPath;

internal static class WorkspaceTheme
{
    internal static Icon LauncherIcon { get; } = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    internal static void MatchCaption(Form form)
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000) || SystemInformation.HighContrast) return;
        void Set(int attribute, int value) => DwmSetWindowAttribute(form.Handle, attribute, ref value, sizeof(int));
        Set(20, 1); // DWMWA_USE_IMMERSIVE_DARK_MODE
        Set(34, ColorTranslator.ToWin32(WorkLine)); // DWMWA_BORDER_COLOR
        Set(35, ColorTranslator.ToWin32(WorkHeader)); // DWMWA_CAPTION_COLOR
        Set(36, ColorTranslator.ToWin32(WorkInk)); // DWMWA_TEXT_COLOR
    }

    internal static ContextMenuStrip WorkMenu() => new()
    {
        BackColor = WorkButtonFill, ForeColor = WorkInk, ShowImageMargin = false, ShowCheckMargin = true,
        Padding = new Padding(4),
        Renderer = SystemInformation.HighContrast ? new ToolStripSystemRenderer() : new ToolStripProfessionalRenderer(new MenuColors())
        { RoundedEdges = false }
    };

    internal static void AttachMenu(Button button, ContextMenuStrip menu)
    {
        button.Click += (_, _) => menu.Show(button, new Point(0, button.Height - 2));
        menu.Opened += (_, _) => Expand(true);
        menu.Closed += (_, _) => Expand(false);
        button.Disposed += (_, _) => menu.Dispose();
        void Expand(bool value)
        {
            if (button is WorkButton workButton) { workButton.Expanded = value; button.Invalidate(); }
        }
    }

    private sealed class MenuColors : ProfessionalColorTable
    {
        public override Color ToolStripDropDownBackground => WorkButtonFill;
        public override Color MenuBorder => WorkLine;
        public override Color MenuItemBorder => WorkLine;
        public override Color MenuItemSelected => WorkPanel;
        public override Color MenuItemSelectedGradientBegin => WorkPanel;
        public override Color MenuItemSelectedGradientEnd => WorkPanel;
        public override Color ImageMarginGradientBegin => WorkButtonFill;
        public override Color ImageMarginGradientMiddle => WorkButtonFill;
        public override Color ImageMarginGradientEnd => WorkButtonFill;
        public override Color CheckBackground => WorkMint;
        public override Color CheckSelectedBackground => WorkMint;
        public override Color SeparatorDark => WorkLine;
        public override Color SeparatorLight => WorkButtonFill;
    }

    internal static Panel InputFrame(TextBox input, int height, string? shortcut = null)
    {
        var frame = new Panel { Dock = DockStyle.Top, Height = height, BackColor = WorkShade,
            Padding = new Padding(12, input.Multiline ? 8 : 9, 12, 7), Margin = Padding.Empty };
        input.BorderStyle = BorderStyle.None;
        input.BackColor = WorkShade;
        input.ForeColor = WorkInk;
        input.Margin = Padding.Empty;
        if (shortcut != null)
        {
            frame.Controls.Add(new Label { Text = shortcut, Dock = DockStyle.Right, Width = 52,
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
            using var edge = new Pen(input.Focused ? WorkCoral : WorkLine);
            e.Graphics.DrawRectangle(edge, 0, 0, frame.Width - 1, frame.Height - 1);
        };
        return frame;
    }

    internal static void Border(Control control, Color? top = null, Color? left = null)
    {
        control.Paint += (_, e) =>
        {
            using var pen = new Pen(WorkLine);
            e.Graphics.DrawRectangle(pen, 0, 0, control.Width - 1, control.Height - 1);
            if (top is { } topColor)
            {
                using var accent = new SolidBrush(topColor);
                e.Graphics.FillRectangle(accent, 0, 0, control.Width, Math.Max(2, control.DeviceDpi / 48));
            }
            if (left is { } leftColor)
            {
                using var accent = new SolidBrush(leftColor);
                e.Graphics.FillRectangle(accent, 0, 0, Math.Max(2, control.DeviceDpi / 48), control.Height);
            }
        };
    }

    internal static Control DialogHeading(Form owner, string title, string description, Color? accent = null)
    {
        var header = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1,
            BackColor = WorkPanel, Padding = new Padding(15, 10, 15, 11), Margin = new Padding(0, 0, 0, 12) };
        var heading = new Label { Text = title, AutoSize = true, Dock = DockStyle.Fill,
            Font = new Font(owner.Font.FontFamily, 14, FontStyle.Bold) };
        heading.Disposed += (_, _) => heading.Font.Dispose();
        header.Controls.Add(heading, 0, 0);
        header.Controls.Add(new Label { Text = description, AutoSize = true, Dock = DockStyle.Fill,
            ForeColor = WorkMuted }, 0, 1);
        Border(header, left: accent ?? WorkCoral);
        return header;
    }

    internal static bool Confirm(Form owner, string title, string description, string action, string cancelLabel)
    {
        using var dialog = new Form { Text = title, ClientSize = new Size(510, 165), Font = owner.Font,
            Padding = new Padding(16), StartPosition = FormStartPosition.CenterParent };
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
                    case Button button:
                        StyleWorkButton(button, button == primary ? WorkCoral : null);
                        button.MinimumSize = new Size(0, 35);
                        button.Padding = new Padding(8, 1, 8, 1);
                        if (button is WorkButton work) work.Accent = button == primary ? WorkCoral : null;
                        break;
                    case TextBox input: StyleWorkInput(input); break;
                    case ListBox or ListView: child.BackColor = WorkPanel; child.ForeColor = WorkInk; break;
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
