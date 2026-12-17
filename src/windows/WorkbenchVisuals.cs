using System.Diagnostics;
using System.ComponentModel;
using System.Drawing.Drawing2D;

namespace SemantiPath;

/// <summary>
/// Runtime palette facade. Colours come from <see cref="UiThemes.Current"/>, so
/// switching theme rebuilds a window with a different recipe while every
/// painter keeps reading the same semantic names.
/// </summary>
internal static class WorkbenchPalette
{
    internal static Color WorkCanvas => UiThemes.Current.Canvas;
    internal static Color WorkPanel => UiThemes.Current.Panel;
    internal static Color WorkPanelAlt => UiThemes.Current.PanelAlt;
    internal static Color WorkHeader => UiThemes.Current.Header;
    internal static Color WorkButtonFill => UiThemes.Current.ButtonFill;
    internal static Color WorkLine => UiThemes.Current.Line;
    internal static Color WorkInk => UiThemes.Current.Ink;
    internal static Color WorkMuted => UiThemes.Current.Muted;
    internal static Color WorkCoral => UiThemes.Current.Accent;
    internal static Color WorkMint => UiThemes.Current.Secondary;
    internal static Color WorkShade => UiThemes.Current.Shade;
    internal static Color WorkShadow => UiThemes.Current.Shadow;
    internal static Color WorkError => UiThemes.Current.Error;
    internal static Color WorkBerry => UiThemes.Current.Berry;
    internal static Color WorkBerrySoft => UiThemes.Current.BerrySoft;
    internal static Color WorkTealDeep => UiThemes.Current.TealDeep;
    internal static Color WorkGold => UiThemes.Current.Gold;
    internal static Color WorkHover => UiThemes.Current.Hover;
    internal static Color WorkSelection => UiThemes.Current.Selection;
    internal static Color WorkSelectionInk => UiThemes.Current.SelectionInk;
    internal static Color WorkWall => UiThemes.Current.Wall;
    internal static Color WorkMortar => UiThemes.Current.Mortar;
    internal static Color WorkShard => UiThemes.Current.Shard;
    internal static Color WorkShardDim => UiThemes.Current.ShardDim;
    internal static Color WorkGlow => UiThemes.Current.Glow;

    internal static bool Minimal => UiThemes.Current.Minimal;
    internal static bool GameArt => UiThemes.Current.GameArt;
    internal static string HeadingPrefix => UiThemes.Current.HeadingPrefix;

    /// <summary>First opaque ancestor colour, used to clear custom-painted control corners.</summary>
    private static Color GradColor(Color chosen, Color fallback) => chosen.IsEmpty ? fallback : chosen;

    internal static bool HasGradient =>
        !UiThemes.Current.GradientStart.IsEmpty && !UiThemes.Current.GradientMid.IsEmpty && !UiThemes.Current.GradientEnd.IsEmpty;

    internal static bool HasArtGradient =>
        !UiThemes.Current.ArtStart.IsEmpty && !UiThemes.Current.ArtMid.IsEmpty && !UiThemes.Current.ArtEnd.IsEmpty;

    /// <summary>Three-stop blue/purple/orange gradient brush for the game style; flat accent fallback elsewhere.</summary>
    internal static LinearGradientBrush TriBrush(Rectangle bounds, float angle = 0f, bool art = false)
    {
        Color start = GradColor(art ? UiThemes.Current.ArtStart : UiThemes.Current.GradientStart, WorkCoral);
        Color mid = GradColor(art ? UiThemes.Current.ArtMid : UiThemes.Current.GradientMid, WorkCoral);
        Color end = GradColor(art ? UiThemes.Current.ArtEnd : UiThemes.Current.GradientEnd, WorkCoral);
        var brush = new LinearGradientBrush(bounds, start, end, angle);
        if (!start.IsEmpty)
            brush.InterpolationColors = new ColorBlend { Colors = [start, mid, end], Positions = [0f, 0.5f, 1f] };
        return brush;
    }

    internal static void FillTriGradient(Graphics graphics, Rectangle bounds, float angle = 0f, bool art = false)
    {
        if (bounds.Width <= 0 || bounds.Height <= 0) return;
        using var brush = TriBrush(bounds, angle, art);
        graphics.FillRectangle(brush, bounds);
    }

    internal static Color SurfaceOf(Control? control)
    {
        for (Control? current = control?.Parent; current != null; current = current.Parent)
        {
            Color color = current.BackColor;
            if (color.A == 255) return color;
        }
        return WorkCanvas;
    }

    /// <summary>Readable ink for text placed on an arbitrary accent or tinted surface.</summary>
    internal static Color InkOn(Color background)
    {
        double luma = 0.299 * background.R + 0.587 * background.G + 0.114 * background.B;
        return luma > 140 ? UiThemes.Current.DarkInk : Color.White;
    }

    internal static GraphicsPath CardPath(Rectangle bounds, int cut)
    {
        var path = new GraphicsPath();
        if (bounds.Width <= 0 || bounds.Height <= 0) return path;
        if (UiThemes.Current.Minimal)
        {
            float radius = Math.Max(0, Math.Min(cut, Math.Min(bounds.Width, bounds.Height) / 2f));
            if (radius < 0.5f) { path.AddRectangle(bounds); return path; }
            float diameter = radius * 2;
            path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
            path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
            path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
            path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
            return path;
        }
        int c = Math.Max(1, Math.Min(cut, Math.Min(bounds.Width, bounds.Height) / 3));
        path.AddPolygon([
            new Point(bounds.Left + c, bounds.Top), new Point(bounds.Right - c, bounds.Top),
            new Point(bounds.Right, bounds.Top + c), new Point(bounds.Right, bounds.Bottom - c),
            new Point(bounds.Right - c, bounds.Bottom), new Point(bounds.Left + c, bounds.Bottom),
            new Point(bounds.Left, bounds.Bottom - c), new Point(bounds.Left, bounds.Top + c),
        ]);
        path.CloseFigure();
        return path;
    }

    internal static void StyleWorkButton(Button button, Color? accent)
    {
        button.FlatStyle = FlatStyle.Flat;
        button.BackColor = accent ?? WorkButtonFill;
        button.ForeColor = accent.HasValue ? InkOn(accent.Value) : WorkInk;
        button.UseVisualStyleBackColor = false;
        button.FlatAppearance.BorderColor = accent ?? WorkLine;
        button.FlatAppearance.MouseOverBackColor = accent.HasValue ? ControlPaint.Light(button.BackColor, .10f)
            : Minimal ? WorkHover : ControlPaint.Light(button.BackColor, .10f);
        button.FlatAppearance.MouseDownBackColor = accent.HasValue ? ControlPaint.Dark(button.BackColor, .08f)
            : Minimal ? WorkPanelAlt : ControlPaint.Light(button.BackColor, .20f);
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
    protected override void OnEnabledChanged(EventArgs e) { base.OnEnabledChanged(e); Invalidate(); }
    protected override void OnGotFocus(EventArgs e) { base.OnGotFocus(e); Invalidate(); }
    protected override void OnLostFocus(EventArgs e) { base.OnLostFocus(e); Invalidate(); }

    private static Color NeutralHover(Color fill) =>
        WorkbenchPalette.Minimal && fill.R > 200 ? WorkbenchPalette.WorkHover : ControlPaint.Light(fill, .13f);

    protected override void OnPaint(PaintEventArgs e)
    {
        if (SystemInformation.HighContrast) { base.OnPaint(e); return; }
        int px = Math.Max(1, LogicalToDeviceUnits(1));
        if (WorkbenchPalette.Minimal) { PaintMinimal(e.Graphics, px); return; }
        e.Graphics.SmoothingMode = SmoothingMode.None;
        e.Graphics.Clear(Parent?.BackColor ?? WorkbenchPalette.WorkCanvas);
        int faceTop = pressed ? px : 0;
        int faceHeight = Math.Max(1, Height - px * 3);
        var shadowRect = new Rectangle(0, px, Width - 1, Math.Max(1, Height - px * 2));
        var face = new Rectangle(0, faceTop, Width - 1, faceHeight);
        int cut = Math.Max(2, Math.Min(LogicalToDeviceUnits(5), face.Height / 4));
        Color fill = Enabled ? Accent ?? WorkbenchPalette.WorkButtonFill : WorkbenchPalette.WorkCanvas;
        if (Enabled && (hover || Expanded)) fill = Accent.HasValue ? ControlPaint.Light(fill, .14f) : NeutralHover(fill);
        if (Enabled && pressed) fill = Accent.HasValue ? ControlPaint.Dark(fill, .12f) : ControlPaint.Light(fill, .23f);
        Color borderColor = !Enabled ? WorkbenchPalette.WorkLine
            : Focused || Expanded ? WorkbenchPalette.WorkCoral
            : Accent.HasValue ? ControlPaint.Light(fill, .22f) : WorkbenchPalette.WorkLine;
        using var shadowPath = WorkbenchPalette.CardPath(shadowRect, cut);
        using var shadow = new SolidBrush(WorkbenchPalette.WorkShadow);
        e.Graphics.FillPath(shadow, shadowPath);
        using var path = WorkbenchPalette.CardPath(face, cut);
        using var paper = new SolidBrush(fill);
        using var border = new Pen(borderColor);
        e.Graphics.FillPath(paper, path);
        e.Graphics.DrawPath(border, path);
        if (Enabled && face.Width > px * 8 && face.Height > px * 6)
        {
            using var glint = new Pen(Color.FromArgb(38, WorkbenchPalette.WorkInk));
            e.Graphics.DrawLine(glint, face.Left + cut + px, face.Top + px, face.Right - cut - px, face.Top + px);
        }
        Color ink = !Enabled ? WorkbenchPalette.WorkMuted : Accent.HasValue ? WorkbenchPalette.InkOn(fill) : WorkbenchPalette.WorkInk;
        var textRect = new Rectangle(face.Left + px * 2, face.Top, Math.Max(1, face.Width - px * 4), face.Height);
        TextRenderer.DrawText(e.Graphics, Text, Font, textRect, ink, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter |
            TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine);
        if (Enabled && Focused && ShowFocusCues)
        {
            var focus = Rectangle.Inflate(face, -px * 4, -px * 4);
            if (focus.Width > 0 && focus.Height > 0) ControlPaint.DrawFocusRectangle(e.Graphics, focus, ink, fill);
        }
    }

    private void PaintMinimal(Graphics graphics, int px)
    {
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        graphics.Clear(WorkbenchPalette.SurfaceOf(this));
        bool filled = Accent.HasValue;
        Color fill = Enabled ? Accent ?? WorkbenchPalette.WorkButtonFill : WorkbenchPalette.WorkPanelAlt;
        if (Enabled && pressed) fill = filled ? ControlPaint.Dark(fill, .08f) : WorkbenchPalette.WorkPanelAlt;
        else if (Enabled && (hover || Expanded)) fill = filled ? ControlPaint.Light(fill, .10f) : WorkbenchPalette.WorkHover;
        Color border = !Enabled ? WorkbenchPalette.WorkLine
            : Focused || Expanded ? WorkbenchPalette.WorkCoral
            : filled ? ControlPaint.Light(fill, .08f) : WorkbenchPalette.WorkLine;
        int offset = pressed ? px : 0;
        var face = new Rectangle(0, offset, Width - 1, Math.Max(1, Height - 1 - offset));
        int cut = Math.Max(3, Math.Min(LogicalToDeviceUnits(7), face.Height / 4));
        using var path = WorkbenchPalette.CardPath(face, cut);
        using var paper = new SolidBrush(fill);
        using var edge = new Pen(border, px);
        graphics.FillPath(paper, path);
        graphics.DrawPath(edge, path);
        Color ink = !Enabled ? WorkbenchPalette.WorkMuted
            : filled ? WorkbenchPalette.InkOn(fill) : WorkbenchPalette.WorkInk;
        var textRect = new Rectangle(face.Left + px * 3, face.Top, Math.Max(1, face.Width - px * 6), face.Height);
        TextRenderer.DrawText(graphics, Text, Font, textRect, ink, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter |
            TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine);
        if (Enabled && Focused && ShowFocusCues)
        {
            var focus = Rectangle.Inflate(face, -px * 3, -px * 3);
            if (focus.Width > 0 && focus.Height > 0) ControlPaint.DrawFocusRectangle(graphics, focus, ink, fill);
        }
    }
}

internal sealed class WorkCheckBox : CheckBox
{
    private bool hover;

    internal WorkCheckBox()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        AutoSize = true;
        BackColor = WorkbenchPalette.WorkCanvas;
        ForeColor = WorkbenchPalette.WorkInk;
        FlatStyle = FlatStyle.Flat;
    }

    protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hover = true; Invalidate(); }
    protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hover = false; Invalidate(); }
    protected override void OnGotFocus(EventArgs e) { base.OnGotFocus(e); Invalidate(); }
    protected override void OnLostFocus(EventArgs e) { base.OnLostFocus(e); Invalidate(); }
    protected override void OnCheckedChanged(EventArgs e) { base.OnCheckedChanged(e); Invalidate(); }
    protected override void OnEnabledChanged(EventArgs e) { base.OnEnabledChanged(e); Invalidate(); }

    public override Size GetPreferredSize(Size proposedSize)
    {
        int box = LogicalToDeviceUnits(20);
        int gap = LogicalToDeviceUnits(9);
        var size = TextRenderer.MeasureText(Text, Font, new Size(int.MaxValue, int.MaxValue),
            TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
        return new Size(box + gap + size.Width + LogicalToDeviceUnits(2), Math.Max(box, size.Height) + LogicalToDeviceUnits(4));
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        if (SystemInformation.HighContrast) { base.OnPaint(e); return; }
        int box = LogicalToDeviceUnits(20);
        int gap = LogicalToDeviceUnits(9);
        int px = Math.Max(1, LogicalToDeviceUnits(1));
        bool minimal = WorkbenchPalette.Minimal;
        if (minimal) e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        e.Graphics.Clear(BackColor);
        var check = new Rectangle(0, Math.Max(0, (Height - box) / 2), box, box);
        Color boxFill;
        if (minimal)
            boxFill = !Enabled ? WorkbenchPalette.WorkPanelAlt : Checked ? WorkbenchPalette.WorkCoral
                : hover ? WorkbenchPalette.WorkHover : WorkbenchPalette.WorkShade;
        else
            boxFill = Checked ? WorkbenchPalette.WorkCoral : hover ? WorkbenchPalette.WorkPanelAlt : WorkbenchPalette.WorkShade;
        Color edgeColor = !Enabled ? WorkbenchPalette.WorkLine
            : Checked || (minimal ? Focused : hover || Focused) ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkLine;
        using var path = WorkbenchPalette.CardPath(check, LogicalToDeviceUnits(4));
        using var paper = new SolidBrush(boxFill);
        using var edge = new Pen(edgeColor, px);
        e.Graphics.FillPath(paper, path);
        e.Graphics.DrawPath(edge, path);
        if (Checked)
        {
            Color markColor = WorkbenchPalette.InkOn(boxFill);
            using var mark = new Pen(markColor, Math.Max(1, LogicalToDeviceUnits(2)))
                { StartCap = LineCap.Round, EndCap = LineCap.Round };
            int left = check.Left + LogicalToDeviceUnits(5), top = check.Top + LogicalToDeviceUnits(5);
            e.Graphics.DrawLines(mark, [
                new Point(left, top + box / 3), new Point(left + box / 5, top + box / 2),
                new Point(left + box / 2, top + box / 5),
            ]);
        }
        var textRect = new Rectangle(box + gap, 0, Math.Max(1, Width - box - gap), Height);
        TextRenderer.DrawText(e.Graphics, Text, Font, textRect, Enabled ? WorkbenchPalette.WorkInk : WorkbenchPalette.WorkMuted,
            TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        if (Enabled && Focused && ShowFocusCues)
        {
            var focus = new Rectangle(textRect.Left, 1, textRect.Width - 1, Height - 3);
            if (focus.Width > 0) ControlPaint.DrawFocusRectangle(e.Graphics, focus, WorkbenchPalette.WorkInk, BackColor);
        }
    }
}

internal sealed class SignatureTile : Button
{
    private readonly string original, kind, state;
    private readonly Color stateColor;
    private readonly bool synced;
    private readonly System.Windows.Forms.Timer revealTimer = new() { Interval = 15 };
    private readonly Stopwatch revealClock = new();
    private bool animateIn, hover, selected, selectable;
    private int revealDelay;
    private Font? titleFont, stateFont, monoFont;
    private const int RevealDuration = 210;
    private const int MinimalRevealDuration = 130;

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
        revealTimer.Tick += (_, _) =>
        {
            int duration = WorkbenchPalette.Minimal ? MinimalRevealDuration : RevealDuration;
            if (!animateIn || revealClock.Elapsed.TotalMilliseconds >= revealDelay + duration)
            {
                animateIn = false;
                revealTimer.Stop();
            }
            Invalidate();
        };
    }

    [Browsable(false)]
    [DesignerSerializationVisibility(DesignerSerializationVisibility.Hidden)]
    internal bool Selectable
    {
        get => selectable;
        set { if (selectable == value) return; selectable = value; if (!value) selected = false; Invalidate(); }
    }

    [Browsable(false)]
    [DesignerSerializationVisibility(DesignerSerializationVisibility.Hidden)]
    internal bool Selected
    {
        get => selected;
        set { if (selected == value) return; selected = value; Invalidate(); }
    }

    internal void AnimateIn(int order)
    {
        if (!UiThemes.MotionEnabled) return;
        revealDelay = WorkbenchPalette.GameArt ? Math.Min(order * 18, 220) : 0;
        animateIn = true;
        revealClock.Restart();
        revealTimer.Start();
        Invalidate();
    }

    private void EnsureFonts()
    {
        if (titleFont != null && titleFont.FontFamily.Name == Font.FontFamily.Name) return;
        titleFont?.Dispose();
        stateFont?.Dispose();
        monoFont?.Dispose();
        titleFont = new Font(Font.FontFamily, 12.5f, FontStyle.Bold);
        stateFont = new Font(Font.FontFamily, 9.5f, FontStyle.Regular);
        monoFont = new Font("Consolas", 8.5f);
    }

    protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hover = true; Invalidate(); }
    protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hover = false; Invalidate(); }
    protected override void OnEnabledChanged(EventArgs e) { base.OnEnabledChanged(e); Invalidate(); }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            revealTimer.Dispose();
            titleFont?.Dispose();
            stateFont?.Dispose();
            monoFont?.Dispose();
        }
        base.Dispose(disposing);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        EnsureFonts();
        int Px(int n) => LogicalToDeviceUnits(n);
        bool minimal = WorkbenchPalette.Minimal;
        int duration = minimal ? MinimalRevealDuration : RevealDuration;
        double progress = 1;
        if (animateIn)
        {
            double elapsed = revealClock.Elapsed.TotalMilliseconds - revealDelay;
            progress = Math.Clamp(elapsed / duration, 0, 1);
        }
        double eased = progress * progress * (3 - 2 * progress);
        int slide = animateIn ? (int)Math.Round((1 - eased) * Px(minimal ? 5 : 13)) : 0;
        bool highlighted = hover || Focused || selected;
        int cut = Px(minimal ? 6 : 5);
        var bounds = new Rectangle(0, slide, Width - 1, Height - 1);
        var card = new Rectangle(bounds.Left, bounds.Top, bounds.Width, Math.Max(1, bounds.Height - Px(minimal ? 1 : 3)));
        if (card.Width < Px(110)) return;
        if (minimal)
        {
            e.Graphics.Clear(WorkbenchPalette.SurfaceOf(this));
            PaintMinimal(e.Graphics, card, highlighted, cut);
            return;
        }

        int px = Math.Max(1, Px(1));
        var shadowRect = new Rectangle(0, slide + Px(3), Width - 1, Math.Max(1, Height - Px(2)));
        Color fill = selected ? WorkbenchPalette.WorkBerrySoft
            : highlighted ? WorkbenchPalette.WorkHover
            : synced ? WorkbenchPalette.WorkTealDeep : WorkbenchPalette.WorkPanel;
        Color line = highlighted ? WorkbenchPalette.WorkCoral : synced ? WorkbenchPalette.WorkMint : WorkbenchPalette.WorkLine;
        using var shadowPath = WorkbenchPalette.CardPath(shadowRect, cut);
        using var shadow = new SolidBrush(WorkbenchPalette.WorkShadow);
        e.Graphics.FillPath(shadow, shadowPath);
        using var body = WorkbenchPalette.CardPath(card, cut);
        using var background = new SolidBrush(fill);
        using var border = new Pen(line, px);
        e.Graphics.FillPath(background, body);
        e.Graphics.DrawPath(border, body);
        var inner = Rectangle.Inflate(card, -Px(3), -Px(3));
        if (inner.Width > Px(12) && inner.Height > Px(12))
        {
            using var innerPath = WorkbenchPalette.CardPath(inner, Math.Max(1, cut - Px(1)));
            using var innerLine = new Pen(Color.FromArgb(58, WorkbenchPalette.WorkInk));
            e.Graphics.DrawPath(innerLine, innerPath);
        }
        if (synced || highlighted)
        {
            using var accent = new SolidBrush(synced ? WorkbenchPalette.WorkMint : WorkbenchPalette.WorkCoral);
            e.Graphics.FillRectangle(accent, card.Left, card.Top, Px(4), card.Height);
        }
        if (synced)
        {
            using var gem = new SolidBrush(WorkbenchPalette.WorkGold);
            e.Graphics.FillRectangle(gem, card.Right - Px(16), card.Top + Px(12), Px(5), Px(5));
        }
        var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
        if (!selectable)
        {
            var badge = new Rectangle(Px(14), card.Top + Px(15), Px(42), Px(42));
            using var badgePath = WorkbenchPalette.CardPath(badge, Px(4));
            using var badgeFill = new SolidBrush(highlighted ? WorkbenchPalette.WorkBerry : WorkbenchPalette.WorkShade);
            using var badgeEdge = new Pen(highlighted ? WorkbenchPalette.WorkCoral : synced ? WorkbenchPalette.WorkMint : WorkbenchPalette.WorkLine);
            e.Graphics.FillPath(badgeFill, badgePath);
            e.Graphics.DrawPath(badgeEdge, badgePath);
            TextRenderer.DrawText(e.Graphics, kind, monoFont, badge, highlighted ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkMint,
                flags | TextFormatFlags.HorizontalCenter);
        }
        int left = Px(69), w = Math.Max(1, Width - left - Px(25));
        TextRenderer.DrawText(e.Graphics, Text, titleFont, new Rectangle(left, card.Top + Px(7), w, Px(25)),
            Enabled ? WorkbenchPalette.WorkInk : WorkbenchPalette.WorkMuted, flags);
        TextRenderer.DrawText(e.Graphics, original, monoFont, new Rectangle(left, card.Top + Px(32), w, Px(19)),
            WorkbenchPalette.WorkMuted, flags);
        TextRenderer.DrawText(e.Graphics, state, stateFont, new Rectangle(left, card.Top + Px(57), w, Px(23)), stateColor, flags);
        if (selectable)
        {
            var check = new Rectangle(Px(22), card.Top + Px(24), Px(24), Px(24));
            using var checkPath = WorkbenchPalette.CardPath(check, Px(3));
            using var checkFill = new SolidBrush(selected ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkShade);
            using var checkEdge = new Pen(selected || hover || Focused ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkLine);
            e.Graphics.FillPath(checkFill, checkPath);
            e.Graphics.DrawPath(checkEdge, checkPath);
            if (selected)
            {
                Color markColor = WorkbenchPalette.InkOn(WorkbenchPalette.WorkCoral);
                using var mark = new Pen(markColor, Px(2)) { StartCap = LineCap.Round, EndCap = LineCap.Round };
                e.Graphics.DrawLines(mark, [new Point(Px(28), card.Top + Px(36)), new Point(Px(32), card.Top + Px(40)), new Point(Px(40), card.Top + Px(32))]);
            }
        }
        else
        {
            Color arrow = highlighted ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkMuted;
            TextRenderer.DrawText(e.Graphics, "›", stateFont, new Rectangle(Width - Px(23), card.Top, Px(16), card.Height), arrow, flags);
        }
    }

    private void PaintMinimal(Graphics graphics, Rectangle card, bool highlighted, int cut)
    {
        int Px(int n) => LogicalToDeviceUnits(n);
        int px = Math.Max(1, Px(1));
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        Color fill = selected ? WorkbenchPalette.WorkBerrySoft
            : highlighted ? WorkbenchPalette.WorkHover
            : synced ? WorkbenchPalette.WorkTealDeep : WorkbenchPalette.WorkPanel;
        Color border = selected || Focused ? WorkbenchPalette.WorkCoral
            : synced ? WorkbenchPalette.WorkMint : WorkbenchPalette.WorkLine;
        using var body = WorkbenchPalette.CardPath(card, cut);
        using var background = new SolidBrush(fill);
        using var edge = new Pen(border, px);
        graphics.FillPath(background, body);
        graphics.DrawPath(edge, body);
        if (selected || synced || highlighted)
        {
            var saved = graphics.Save();
            graphics.SetClip(body);
            using var accent = new SolidBrush(selected ? WorkbenchPalette.WorkCoral
                : synced ? WorkbenchPalette.WorkMint : WorkbenchPalette.WorkCoral);
            int width = highlighted && !selected && !synced ? Px(2) : Px(3);
            graphics.FillRectangle(accent, card.Left, card.Top, width, card.Height);
            graphics.Restore(saved);
        }
        var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;
        int textLeft;
        if (selectable)
        {
            var check = new Rectangle(Px(16), card.Top + (card.Height - Px(22)) / 2, Px(22), Px(22));
            Color boxFill = selected ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkShade;
            Color boxInk = WorkbenchPalette.InkOn(boxFill);
            using var boxPath = WorkbenchPalette.CardPath(check, Px(5));
            using var boxBrush = new SolidBrush(boxFill);
            using var boxEdge = new Pen(selected || hover || Focused ? WorkbenchPalette.WorkCoral : WorkbenchPalette.WorkLine, px);
            graphics.FillPath(boxBrush, boxPath);
            graphics.DrawPath(boxEdge, boxPath);
            if (selected)
            {
                using var mark = new Pen(boxInk, Math.Max(1, Px(2))) { StartCap = LineCap.Round, EndCap = LineCap.Round };
                graphics.DrawLines(mark, [
                    new Point(check.Left + check.Width / 4, check.Top + check.Height / 2),
                    new Point(check.Left + check.Width / 2 - Px(1), check.Bottom - check.Height / 4),
                    new Point(check.Right - check.Width / 5, check.Top + check.Height / 4),
                ]);
            }
            textLeft = Px(50);
        }
        else
        {
            TextRenderer.DrawText(graphics, kind, monoFont, new Rectangle(Px(15), card.Top, Px(42), card.Height),
                highlighted ? WorkbenchPalette.WorkInk : WorkbenchPalette.WorkMuted, flags);
            textLeft = Px(62);
        }
        int textWidth = Math.Max(1, card.Right - textLeft - Px(24));
        TextRenderer.DrawText(graphics, Text, titleFont, new Rectangle(textLeft, card.Top + Px(11), textWidth, Px(24)),
            Enabled ? WorkbenchPalette.WorkInk : WorkbenchPalette.WorkMuted, flags);
        TextRenderer.DrawText(graphics, original, monoFont, new Rectangle(textLeft, card.Top + Px(37), textWidth, Px(18)),
            WorkbenchPalette.WorkMuted, flags);
        TextRenderer.DrawText(graphics, state, stateFont, new Rectangle(textLeft, card.Top + Px(59), textWidth, Px(22)),
            stateColor, flags);
        if (!selectable)
        {
            Color arrow = highlighted || synced ? WorkbenchPalette.WorkInk : WorkbenchPalette.WorkMuted;
            TextRenderer.DrawText(graphics, "›", stateFont, new Rectangle(card.Right - Px(22), card.Top, Px(14), card.Height), arrow, flags);
        }
    }
}

internal sealed class SignatureStack : Control
{
    private readonly System.Windows.Forms.Timer frames = new() { Interval = 15 };
    private readonly Stopwatch clock = new();
    private string front = "zh", rear = "en", text = "", realName = "", oldText = "";
    private bool playing;
    private Font? titleFont, tagFont, monoFont;
    private const double Duration = 210;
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
        bool exchange = animate && UiThemes.PlayfulMotion && front != lang && realName == original
            && SystemInformation.IsMenuAnimationEnabled && !SystemInformation.HighContrast;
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

    private void EnsureFonts()
    {
        if (titleFont != null && titleFont.FontFamily.Name == Font.FontFamily.Name) return;
        titleFont?.Dispose();
        tagFont?.Dispose();
        monoFont?.Dispose();
        titleFont = new Font(Font.FontFamily, 12, FontStyle.Bold);
        tagFont = new Font(Font.FontFamily, 8, FontStyle.Bold);
        monoFont = new Font("Consolas", 8.5f);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            frames.Dispose();
            titleFont?.Dispose();
            tagFont?.Dispose();
            monoFont?.Dispose();
        }
        base.Dispose(disposing);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        EnsureFonts();
        int Px(int n) => LogicalToDeviceUnits(n);
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        if (WorkbenchPalette.Minimal) { PaintMinimalPreview(e.Graphics, Px); return; }
        int width = Math.Min(Width - Px(42), Px(Compact ? 115 : 147));
        int height = Math.Min(Height - Px(Compact ? 24 : 61), Px(Compact ? 39 : 70));
        if (width < Px(65) || height < Px(23)) return;
        int shift = Px(Compact ? 13 : 22);
        int left = (Width - width - shift) / 2;
        int top = Math.Max(Px(4), (Height - height - Px(Compact ? 22 : 64)) / 2);
        var upper = new Rectangle(left + shift, top, width, height);
        var lower = new Rectangle(left, top + Px(Compact ? 19 : 29), width, height);
        double raw = playing ? Math.Clamp(clock.Elapsed.TotalMilliseconds / Duration, 0, 1) : 1;
        double t = raw * raw * (3 - 2 * raw);
        int offset = (int)Math.Round(Math.Sin(t * Math.PI) * Px(Compact ? 6 : 13));
        if (t < .5)
        {
            var incoming = upper; incoming.Offset(0, -offset);
            var outgoing = lower; outgoing.Offset(0, offset);
            DrawCard(incoming, front, "", false, t);
            DrawCard(outgoing, rear, oldText, true, t);
        }
        else
        {
            upper.Offset(0, -offset);
            lower.Offset(0, offset);
            DrawCard(upper, rear, "", false, t);
            DrawCard(lower, front, text, true, t);
        }

        if (!Compact && realName.Length > 0)
        {
            var file = new Rectangle(left, top + height + Px(43), width + shift, Px(23));
            using var background = new SolidBrush(WorkbenchPalette.WorkHeader);
            using var border = new Pen(WorkbenchPalette.WorkLine);
            using var chip = WorkbenchPalette.CardPath(file, Px(4));
            e.Graphics.FillPath(background, chip);
            e.Graphics.DrawPath(border, chip);
            using var chipLine = new Pen(Color.FromArgb(64, WorkbenchPalette.WorkMint));
            var inner = Rectangle.Inflate(file, -Px(2), -Px(2));
            if (inner.Width > 4 && inner.Height > 4)
                e.Graphics.DrawLine(chipLine, inner.Left + Px(3), inner.Top, inner.Right - Px(3), inner.Top);
            TextRenderer.DrawText(e.Graphics, realName, monoFont, file, WorkbenchPalette.WorkInk,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
        }

        void DrawCard(Rectangle rect, string lang, string title, bool face, double phase)
        {
            var fill = lang is "en" or "原名" or "REAL" ? WorkbenchPalette.WorkMint : WorkbenchPalette.WorkCoral;
            var saved = e.Graphics.Save();
            float swing = (float)(Math.Sin(phase * Math.PI) * (face ? -2.4 : 2.4));
            e.Graphics.TranslateTransform(rect.Left + rect.Width / 2f, rect.Top + rect.Height / 2f);
            e.Graphics.RotateTransform((face ? -4 : 5) + swing);
            rect.Offset(-(rect.Left + rect.Width / 2), -(rect.Top + rect.Height / 2));
            using var path = WorkbenchPalette.CardPath(rect, Px(6));
            using var paper = new SolidBrush(fill);
            using var edge = new Pen(WorkbenchPalette.WorkShade, Px(2));
            using var shadow = new SolidBrush(Color.FromArgb(150, WorkbenchPalette.WorkShade));
            e.Graphics.TranslateTransform(0, Px(3));
            e.Graphics.FillPath(shadow, path);
            e.Graphics.TranslateTransform(0, -Px(3));
            e.Graphics.FillPath(paper, path);
            e.Graphics.DrawPath(edge, path);
            var inner = Rectangle.Inflate(rect, -Px(4), -Px(4));
            if (inner.Width > Px(8) && inner.Height > Px(8))
            {
                using var innerPath = WorkbenchPalette.CardPath(inner, Px(3));
                using var innerEdge = new Pen(Color.FromArgb(88, WorkbenchPalette.WorkShade), Math.Max(1, Px(1)));
                e.Graphics.DrawPath(innerEdge, innerPath);
            }
            e.Graphics.Restore(saved);
            var flags = TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter;
            rect = face ? lower : upper;
            rect.Offset(0, face ? offset : -offset);
            var tag = new Rectangle(rect.Right - Px(45), rect.Top + Px(!face && Compact ? 2 : 5), Px(37), Px(16));
            using var tagShape = WorkbenchPalette.CardPath(tag, Px(3));
            using var tagFill = new SolidBrush(Color.FromArgb(220, 244, 238, 227));
            e.Graphics.FillPath(tagFill, tagShape);
            string languageTag = lang switch { "zh" => "中文", "en" => "EN", "" => "—", _ => lang.ToUpperInvariant() };
            TextRenderer.DrawText(e.Graphics, languageTag, tagFont, tag, WorkbenchPalette.WorkShade, flags | TextFormatFlags.HorizontalCenter);
            if (face && !Compact)
            {
                var label = Rectangle.FromLTRB(rect.Left + Px(10), rect.Top + Px(24), rect.Right - Px(10), rect.Bottom - Px(6));
                TextRenderer.DrawText(e.Graphics, title.Length == 0 ? "—" : title, titleFont, label, WorkbenchPalette.WorkShade, flags);
            }
        }
    }

    private void PaintMinimalPreview(Graphics graphics, Func<int, int> px)
    {
        int width = Math.Min(Width - px(Compact ? 20 : 36), px(Compact ? 146 : 196));
        int height = Math.Min(Height - px(Compact ? 12 : 40), px(Compact ? 44 : 96));
        if (width < px(70) || height < px(22)) return;
        int shift = px(4);
        int left = (Width - width - shift) / 2;
        int top = Math.Max(px(Compact ? 8 : 24), (Height - height - shift) / 2 - px(Compact ? 0 : 4));
        var rearRect = new Rectangle(left + shift, top + shift, width, height);
        var frontRect = new Rectangle(left, top, width, height);
        using (var rearPath = WorkbenchPalette.CardPath(rearRect, px(7)))
        using (var rearFill = new SolidBrush(WorkbenchPalette.WorkPanelAlt))
        using (var rearEdge = new Pen(WorkbenchPalette.WorkLine, 1))
        {
            graphics.FillPath(rearFill, rearPath);
            graphics.DrawPath(rearEdge, rearPath);
        }
        using (var frontPath = WorkbenchPalette.CardPath(frontRect, px(7)))
        using (var frontFill = new SolidBrush(WorkbenchPalette.WorkPanel))
        using (var frontEdge = new Pen(WorkbenchPalette.WorkLine, 1))
        {
            graphics.FillPath(frontFill, frontPath);
            graphics.DrawPath(frontEdge, frontPath);
        }
        string languageTag = front switch { "zh" => "中文", "en" => "EN", "" => "—", _ => front.ToUpperInvariant() };
        using var dot = new SolidBrush(WorkbenchPalette.WorkCoral);
        graphics.FillEllipse(dot, frontRect.Left + px(11), frontRect.Top + px(10), px(5), px(5));
        var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix;
        TextRenderer.DrawText(graphics, languageTag, monoFont,
            new Rectangle(frontRect.Left + px(21), frontRect.Top + px(5), frontRect.Width - px(30), px(18)),
            WorkbenchPalette.WorkMuted, flags);
        if (Compact)
        {
            TextRenderer.DrawText(graphics, text.Length == 0 ? "—" : text, titleFont,
                new Rectangle(frontRect.Left + px(11), frontRect.Top + px(21), frontRect.Width - px(22), Math.Max(1, frontRect.Height - px(25))),
                WorkbenchPalette.WorkInk, flags);
            return;
        }
        TextRenderer.DrawText(graphics, text.Length == 0 ? "—" : text, titleFont,
            new Rectangle(frontRect.Left + px(12), frontRect.Top + px(27), frontRect.Width - px(24), px(28)),
            WorkbenchPalette.WorkInk, flags);
        if (realName.Length == 0) return;
        int dividerY = frontRect.Bottom - px(26);
        using (var divider = new Pen(WorkbenchPalette.WorkLine, 1))
            graphics.DrawLine(divider, frontRect.Left + px(12), dividerY, frontRect.Right - px(12), dividerY);
        TextRenderer.DrawText(graphics, realName, monoFont,
            new Rectangle(frontRect.Left + px(12), dividerY + px(2), frontRect.Width - px(24), px(20)),
            WorkbenchPalette.WorkMuted, flags);
    }
}
