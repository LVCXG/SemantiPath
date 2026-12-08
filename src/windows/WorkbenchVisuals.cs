using System.Diagnostics;
using System.ComponentModel;
using System.Drawing.Drawing2D;

namespace SemantiPath;

internal static class WorkbenchPalette
{
    internal static readonly Color WorkCanvas = Color.FromArgb(25, 34, 44);
    internal static readonly Color WorkPanel = Color.FromArgb(36, 48, 62);
    internal static readonly Color WorkHeader = Color.FromArgb(30, 41, 53);
    internal static readonly Color WorkButtonFill = Color.FromArgb(32, 42, 53);
    internal static readonly Color WorkLine = Color.FromArgb(64, 80, 93);
    internal static readonly Color WorkInk = Color.FromArgb(249, 240, 224);
    internal static readonly Color WorkMuted = Color.FromArgb(186, 202, 212);
    internal static readonly Color WorkCoral = Color.FromArgb(247, 159, 149);
    internal static readonly Color WorkMint = Color.FromArgb(171, 222, 211);
    internal static readonly Color WorkShade = Color.FromArgb(19, 27, 35);
    internal static readonly Color WorkError = Color.FromArgb(255, 179, 170);

    internal static void StyleWorkButton(Button button, Color? accent)
    {
        button.FlatStyle = FlatStyle.Flat;
        button.BackColor = accent ?? WorkButtonFill;
        button.ForeColor = accent.HasValue ? WorkShade : WorkInk;
        button.UseVisualStyleBackColor = false;
        button.FlatAppearance.BorderColor = accent ?? WorkLine;
        button.FlatAppearance.MouseOverBackColor = ControlPaint.Light(button.BackColor, .13f);
        button.FlatAppearance.MouseDownBackColor = ControlPaint.Light(button.BackColor, .23f);
    }

    internal static void StyleWorkInput(TextBox input)
    {
        input.BackColor = input.ReadOnly ? WorkPanel : WorkShade;
        input.ForeColor = WorkInk;
        input.BorderStyle = BorderStyle.FixedSingle;
    }
}

internal class WorkButton : Button
{
    private bool hover, pressed;
    [DesignerSerializationVisibility(DesignerSerializationVisibility.Hidden)]
    internal Color? Accent { get; set; }
    [DesignerSerializationVisibility(DesignerSerializationVisibility.Hidden)]
    internal bool Expanded { get; set; }

    protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hover = true; Invalidate(); }
    protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hover = false; Invalidate(); }
    protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); pressed = e.Button == MouseButtons.Left; Invalidate(); }
    protected override void OnMouseUp(MouseEventArgs e) { base.OnMouseUp(e); pressed = false; Invalidate(); }
    protected override void OnMouseCaptureChanged(EventArgs e) { base.OnMouseCaptureChanged(e); if (!Capture) { pressed = false; Invalidate(); } }

    protected override void OnPaint(PaintEventArgs e)
    {
        if (SystemInformation.HighContrast) { base.OnPaint(e); return; }
        int px = Math.Max(1, LogicalToDeviceUnits(1));
        var face = new Rectangle(0, pressed ? px : 0, Width - 1, Math.Max(1, Height - px * 3));
        var fill = Enabled ? Accent ?? WorkbenchPalette.WorkButtonFill : WorkbenchPalette.WorkCanvas;
        if (Enabled && (hover || Expanded)) fill = ControlPaint.Light(fill, .13f);
        if (Enabled && pressed) fill = ControlPaint.Dark(fill, .1f);
        using var paper = new SolidBrush(fill);
        using var shadow = new SolidBrush(WorkbenchPalette.WorkShade);
        using var border = new Pen(Enabled && (Expanded || Focused)
            ? WorkbenchPalette.WorkCoral : Accent.HasValue && Enabled ? fill : WorkbenchPalette.WorkLine);
        e.Graphics.Clear(Parent?.BackColor ?? WorkbenchPalette.WorkCanvas);
        e.Graphics.FillRectangle(shadow, 0, px, Width, Height - px);
        e.Graphics.FillRectangle(paper, face);
        e.Graphics.DrawRectangle(border, face);
        Color ink = !Enabled ? Color.FromArgb(130, 147, 160) : Accent.HasValue ? WorkbenchPalette.WorkShade : WorkbenchPalette.WorkInk;
        TextRenderer.DrawText(e.Graphics, Text, Font, face, ink, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter |
            TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine);
        if (Focused && ShowFocusCues)
        {
            face.Inflate(-3 * px, -3 * px);
            if (face.Width > 0 && face.Height > 0) ControlPaint.DrawFocusRectangle(e.Graphics, face, ink, fill);
        }
    }
}

internal sealed class SignatureTile : Button
{
    private readonly string original, kind, state;
    private readonly Color stateColor;
    private readonly bool synced;
    private bool hover, selected, selectable;

    internal SignatureTile(string title, string original, string kind, string state, Color stateColor, bool synced)
    {
        this.original = original;
        this.kind = kind.Length == 0 ? "FILE" : kind;
        this.state = state;
        this.stateColor = stateColor;
        this.synced = synced;
        Text = title;
        AccessibleName = title;
        AccessibleDescription = $"{original}, {state}";
        FlatStyle = FlatStyle.Flat;
        Dock = DockStyle.Fill;
        TextAlign = ContentAlignment.MiddleLeft;
        DoubleBuffered = true;
    }

    [System.ComponentModel.Browsable(false)]
    [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
    internal bool Selectable
    {
        get => selectable;
        set { if (selectable == value) return; selectable = value; if (!value) selected = false; Invalidate(); }
    }

    [System.ComponentModel.Browsable(false)]
    [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
    internal bool Selected
    {
        get => selected;
        set { if (selected == value) return; selected = value; Invalidate(); }
    }

    protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hover = true; Invalidate(); }
    protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hover = false; Invalidate(); }

    protected override void OnPaint(PaintEventArgs e)
    {
        int Px(int n) => LogicalToDeviceUnits(n);
        bool highlighted = hover || Focused || selected;
        var bounds = new Rectangle(0, 0, Width - 1, Height - 1);
        using var background = new SolidBrush(synced ? Color.FromArgb(34, 58, 62) :
            highlighted ? Color.FromArgb(47, 40, 52) : Color.FromArgb(35, 44, 54));
        Color line = highlighted ? WorkbenchPalette.WorkCoral : synced ? WorkbenchPalette.WorkMint : WorkbenchPalette.WorkLine;
        using var border = new Pen(line);
        using var shadow = new SolidBrush(WorkbenchPalette.WorkShade);
        e.Graphics.FillRectangle(shadow, bounds);
        bounds.Height -= Px(3);
        e.Graphics.FillRectangle(background, bounds);
        if (bounds.Width < Px(110)) return;
        e.Graphics.DrawRectangle(border, bounds);
        if (synced || highlighted)
        {
            using var accent = new SolidBrush(synced ? WorkbenchPalette.WorkMint : line);
            e.Graphics.FillRectangle(accent, 0, 0, Px(3), Height);
        }
        var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
        using var mono = new Font("Consolas", 8.5f);
        if (!selectable)
        {
            var badge = new Rectangle(Px(13), Px(15), Px(43), Px(43));
            using var badgeFill = new SolidBrush(highlighted ? Color.FromArgb(66, 46, 55) : Color.FromArgb(36, 55, 64));
            e.Graphics.FillRectangle(badgeFill, badge);
            e.Graphics.DrawRectangle(border, badge);
            TextRenderer.DrawText(e.Graphics, kind, mono, badge, highlighted ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkMint,
                flags | TextFormatFlags.HorizontalCenter);
        }
        using var titleFont = new Font(Font.FontFamily, 13, FontStyle.Bold);
        int left = Px(69), w = Math.Max(1, Width - left - Px(25));
        TextRenderer.DrawText(e.Graphics, Text, titleFont, new Rectangle(left, Px(8), w, Px(26)), WorkbenchPalette.WorkInk, flags);
        TextRenderer.DrawText(e.Graphics, original, mono, new Rectangle(left, Px(34), w, Px(20)), WorkbenchPalette.WorkMuted, flags);
        TextRenderer.DrawText(e.Graphics, state, Font, new Rectangle(left, Px(63), w, Px(24)), stateColor, flags);
        if (selectable)
        {
            var check = new Rectangle(Px(22), Px(24), Px(24), Px(24));
            using var checkFill = new SolidBrush(selected ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkShade);
            e.Graphics.FillRectangle(checkFill, check);
            e.Graphics.DrawRectangle(border, check);
            if (selected)
            {
                using var mark = new Pen(WorkbenchPalette.WorkShade, Px(2)) { StartCap = LineCap.Round, EndCap = LineCap.Round };
                e.Graphics.DrawLines(mark, [new Point(Px(28), Px(36)), new Point(Px(32), Px(40)), new Point(Px(40), Px(32))]);
            }
        }
        else TextRenderer.DrawText(e.Graphics, "›", Font, new Rectangle(Width - Px(22), 0, Px(15), Height), WorkbenchPalette.WorkMuted, flags);
    }
}

internal sealed class SignatureStack : Control
{
    private readonly System.Windows.Forms.Timer frames = new() { Interval = 15 };
    private readonly Stopwatch clock = new();
    private string front = "zh", rear = "en", text = "", realName = "", oldText = "";
    private bool playing;
    private const double Duration = 150;
    [DesignerSerializationVisibility(DesignerSerializationVisibility.Hidden)]
    internal bool Compact { get; init; }

    internal SignatureStack()
    {
        DoubleBuffered = true;
        SetStyle(ControlStyles.SupportsTransparentBackColor, true);
        AccessibleRole = AccessibleRole.Graphic;
        frames.Tick += (_, _) =>
        {
            if (clock.Elapsed.TotalMilliseconds >= Duration) Stop();
            Invalidate();
        };
    }

    internal void Set(string lang, string title, string other, string original, bool animate = false)
    {
        bool exchange = animate && front != lang && realName == original && SystemInformation.IsMenuAnimationEnabled;
        if (exchange) oldText = text;
        front = lang;
        rear = other;
        text = title;
        realName = original;
        AccessibleName = original.Length == 0 ? title : $"{lang}: {title} ({original})";
        if (exchange) { playing = true; clock.Restart(); frames.Start(); }
        else Stop();
        Invalidate();
    }

    private void Stop() { playing = false; frames.Stop(); clock.Reset(); }

    protected override void Dispose(bool disposing) { if (disposing) frames.Dispose(); base.Dispose(disposing); }

    protected override void OnPaint(PaintEventArgs e)
    {
        int Px(int n) => LogicalToDeviceUnits(n);
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        int width = Math.Min(Width - Px(42), Px(Compact ? 115 : 147));
        int height = Math.Min(Height - Px(Compact ? 24 : 61), Px(Compact ? 39 : 70));
        if (width < Px(65) || height < Px(23)) return;
        int shift = Px(Compact ? 13 : 22);
        int left = (Width - width - shift) / 2;
        int top = Math.Max(Px(4), (Height - height - Px(Compact ? 22 : 64)) / 2);
        var upper = new Rectangle(left + shift, top, width, height);
        var lower = new Rectangle(left, top + Px(Compact ? 19 : 29), width, height);
        double t = playing ? Math.Clamp(clock.Elapsed.TotalMilliseconds / Duration, 0, 1) : 1;
        int offset = (int)Math.Round(Math.Sin(t * Math.PI) * Px(Compact ? 5 : 12));
        if (t < .5)
        {
            var incoming = upper; incoming.Offset(0, -offset);
            var outgoing = lower; outgoing.Offset(0, offset);
            DrawCard(incoming, front, "", false);
            DrawCard(outgoing, rear, oldText, true);
        }
        else
        {
            upper.Offset(0, -offset);
            lower.Offset(0, offset);
            DrawCard(upper, rear, "", false);
            DrawCard(lower, front, text, true);
        }

        if (!Compact && realName.Length > 0)
        {
            var file = new Rectangle(left, top + height + Px(43), width + shift, Px(23));
            using var background = new SolidBrush(WorkbenchPalette.WorkHeader);
            using var border = new Pen(WorkbenchPalette.WorkLine);
            using var chip = new GraphicsPath();
            using var mono = new Font("Consolas", 8.5f);
            chip.AddRoundedRectangle(file, new Size(Px(4), Px(4)));
            e.Graphics.FillPath(background, chip);
            e.Graphics.DrawPath(border, chip);
            TextRenderer.DrawText(e.Graphics, realName, mono, file, WorkbenchPalette.WorkInk,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
        }

        void DrawCard(Rectangle rect, string lang, string title, bool face)
        {
            var fill = lang is "en" or "原名" or "REAL" ? WorkbenchPalette.WorkMint : WorkbenchPalette.WorkCoral;
            var saved = e.Graphics.Save();
            e.Graphics.TranslateTransform(rect.Left + rect.Width / 2f, rect.Top + rect.Height / 2f);
            e.Graphics.RotateTransform(face ? -4 : 5);
            rect.Offset(-(rect.Left + rect.Width / 2), -(rect.Top + rect.Height / 2));
            using var path = new GraphicsPath();
            path.AddRoundedRectangle(rect, new Size(Px(7), Px(7)));
            using var paper = new SolidBrush(fill);
            using var edge = new Pen(WorkbenchPalette.WorkShade);
            using var shadow = new SolidBrush(Color.FromArgb(130, WorkbenchPalette.WorkShade));
            e.Graphics.TranslateTransform(0, Px(3));
            e.Graphics.FillPath(shadow, path);
            e.Graphics.TranslateTransform(0, -Px(3));
            e.Graphics.FillPath(paper, path);
            e.Graphics.DrawPath(edge, path);
            e.Graphics.Restore(saved);
            var flags = TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter;
            rect = face ? lower : upper;
            rect.Offset(0, face ? offset : -offset);
            var tag = new Rectangle(rect.Right - Px(44), rect.Top + Px(!face && Compact ? 2 : 5), Px(36), Px(15));
            using var tagShape = new GraphicsPath();
            using var tagFill = new SolidBrush(Color.FromArgb(145, 255, 248, 232));
            tagShape.AddRoundedRectangle(tag, new Size(Px(4), Px(4)));
            e.Graphics.FillPath(tagFill, tagShape);
            using var tagFont = new Font(Font.FontFamily, 8, FontStyle.Bold);
            string languageTag = lang switch { "zh" => "中文", "en" => "EN", "" => "—", _ => lang.ToUpperInvariant() };
            TextRenderer.DrawText(e.Graphics, languageTag, tagFont, tag, WorkbenchPalette.WorkShade, flags | TextFormatFlags.HorizontalCenter);
            if (face && !Compact)
            {
                using var titleFont = new Font(Font.FontFamily, 12, FontStyle.Bold);
                var label = Rectangle.FromLTRB(rect.Left + Px(10), rect.Top + Px(24), rect.Right - Px(10), rect.Bottom - Px(6));
                TextRenderer.DrawText(e.Graphics, title.Length == 0 ? "—" : title, titleFont, label, WorkbenchPalette.WorkShade, flags);
            }
        }
    }
}
