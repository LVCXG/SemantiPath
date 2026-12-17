namespace SemantiPath;

internal sealed record UiThemeInfo(string Id, string NameZh, string NameEn, string NoteZh, string NoteEn);

/// <summary>
/// A complete desktop colour and drawing recipe. Game uses the blue-to-purple-
/// to-orange dusk gradient with pixel corners and brick art; the other four are
/// restrained developer-tool themes with distinct temperature: cool charcoal,
/// cool paper, warm charcoal and soft sage parchment.
/// </summary>
internal sealed class UiThemeSpec
{
    internal string Id { get; init; } = "game";
    internal bool Minimal { get; init; }
    internal bool GameArt { get; init; }
    internal bool Dark { get; init; } = true;
    internal string HeadingPrefix { get; init; } = "";
    internal Color Canvas { get; init; }
    internal Color Panel { get; init; }
    internal Color PanelAlt { get; init; }
    internal Color Header { get; init; }
    internal Color ButtonFill { get; init; }
    internal Color Line { get; init; }
    internal Color Ink { get; init; }
    internal Color Muted { get; init; }
    internal Color Accent { get; init; }
    internal Color Secondary { get; init; }
    internal Color Shade { get; init; }
    internal Color Shadow { get; init; }
    internal Color Error { get; init; }
    internal Color Berry { get; init; }
    internal Color BerrySoft { get; init; }
    internal Color TealDeep { get; init; }
    internal Color Gold { get; init; }
    internal Color Hover { get; init; }
    internal Color Selection { get; init; }
    internal Color SelectionInk { get; init; }
    internal Color Wall { get; init; }
    internal Color Mortar { get; init; }
    internal Color Shard { get; init; }
    internal Color ShardDim { get; init; }
    internal Color Glow { get; init; }
    internal Color DarkInk { get; init; }
    /// <summary>Optional three-stop accent gradient (start, middle, end). Empty for flat themes.</summary>
    internal Color GradientStart { get; init; }
    internal Color GradientMid { get; init; }
    internal Color GradientEnd { get; init; }
    /// <summary>Dark backdrop stops for the decorative header artwork.</summary>
    internal Color ArtStart { get; init; }
    internal Color ArtMid { get; init; }
    internal Color ArtEnd { get; init; }
}

internal static class UiThemes
{
    internal static readonly UiThemeInfo[] Catalog =
    [
        new("game", "游戏余烬", "Game",
            "蓝→紫→橙暮色渐变、像素切角、砖墙纹与翻牌动效。",
            "Blue → purple → orange dusk gradient with pixel corners, brick pattern and card-flip motion."),
        new("graphite", "石墨", "Graphite",
            "近黑冷灰、细线边框与靛蓝强调，Linear / Cursor 式开发者工具风。",
            "Near-black cool grays, visible hairlines and an indigo accent — Linear / Cursor-style developer tool."),
        new("paper", "纸白", "Paper",
            "冷调灰蓝画布、清晰边框与蓝色强调，减少纯白眩光。",
            "Cool blue-gray canvas, clear borders and a blue accent that avoids stark white glare."),
        new("ember", "暖石", "Ember",
            "暖炭黑、赤陶强调与墨绿辅助，Claude Code / Codex 式暖色终端感。",
            "Warm charcoal, terracotta accent and sage-leaning secondary — Claude Code / Codex warmth."),
        new("mist", "雾青", "Mist",
            "柔和鼠尾草绿与米白纸面、青绿强调，舒缓的浅色工作台。",
            "Soft sage surfaces, ivory paper and a muted teal accent — a calm light workspace."),
    ];

    internal static readonly UiThemeSpec Game = new()
    {
        Id = "game", GameArt = true, Dark = true, HeadingPrefix = "◆  ",
        Canvas = Color.FromArgb(11, 16, 34), Panel = Color.FromArgb(20, 27, 52),
        PanelAlt = Color.FromArgb(29, 38, 72), Header = Color.FromArgb(16, 22, 50),
        ButtonFill = Color.FromArgb(34, 43, 88), Line = Color.FromArgb(78, 85, 152),
        Ink = Color.FromArgb(247, 243, 238), Muted = Color.FromArgb(168, 174, 220),
        Accent = Color.FromArgb(255, 139, 77), Secondary = Color.FromArgb(111, 183, 255),
        Shade = Color.FromArgb(7, 11, 27), Shadow = Color.FromArgb(5, 8, 20),
        Error = Color.FromArgb(255, 124, 124), Berry = Color.FromArgb(61, 43, 107),
        BerrySoft = Color.FromArgb(42, 33, 79), TealDeep = Color.FromArgb(27, 48, 94),
        Gold = Color.FromArgb(255, 196, 107), Hover = Color.FromArgb(43, 48, 98),
        Selection = Color.FromArgb(124, 92, 255), SelectionInk = Color.FromArgb(248, 245, 255),
        Wall = Color.FromArgb(18, 49, 95), Mortar = Color.FromArgb(59, 67, 132),
        Shard = Color.FromArgb(140, 70, 54), ShardDim = Color.FromArgb(67, 37, 95),
        Glow = Color.FromArgb(75, 43, 110), DarkInk = Color.FromArgb(18, 13, 27),
        GradientStart = Color.FromArgb(76, 141, 255), GradientMid = Color.FromArgb(165, 107, 255),
        GradientEnd = Color.FromArgb(255, 154, 87),
        ArtStart = Color.FromArgb(22, 55, 112), ArtMid = Color.FromArgb(78, 36, 116),
        ArtEnd = Color.FromArgb(150, 66, 46),
    };

    internal static readonly UiThemeSpec Graphite = new()
    {
        Id = "graphite", Minimal = true, GameArt = false, Dark = true, HeadingPrefix = "",
        Canvas = Color.FromArgb(11, 12, 15), Panel = Color.FromArgb(21, 23, 28),
        PanelAlt = Color.FromArgb(29, 32, 39), Header = Color.FromArgb(16, 18, 22),
        ButtonFill = Color.FromArgb(32, 36, 44), Line = Color.FromArgb(52, 58, 70),
        Ink = Color.FromArgb(244, 246, 250), Muted = Color.FromArgb(154, 163, 178),
        Accent = Color.FromArgb(86, 103, 232), Secondary = Color.FromArgb(100, 203, 169),
        Shade = Color.FromArgb(13, 15, 19), Shadow = Color.FromArgb(8, 9, 11),
        Error = Color.FromArgb(248, 113, 113), Berry = Color.FromArgb(42, 48, 89),
        BerrySoft = Color.FromArgb(31, 36, 57), TealDeep = Color.FromArgb(23, 41, 35),
        Gold = Color.FromArgb(229, 181, 103), Hover = Color.FromArgb(34, 39, 50),
        Selection = Color.FromArgb(45, 54, 99), SelectionInk = Color.FromArgb(244, 246, 250),
        Wall = Color.FromArgb(21, 23, 28), Mortar = Color.FromArgb(52, 58, 70),
        Shard = Color.FromArgb(52, 58, 70), ShardDim = Color.FromArgb(29, 32, 39),
        Glow = Color.FromArgb(29, 33, 54), DarkInk = Color.FromArgb(11, 12, 15),
    };

    internal static readonly UiThemeSpec Paper = new()
    {
        Id = "paper", Minimal = true, GameArt = false, Dark = false, HeadingPrefix = "",
        Canvas = Color.FromArgb(231, 237, 243), Panel = Color.FromArgb(243, 246, 250),
        PanelAlt = Color.FromArgb(219, 228, 238), Header = Color.FromArgb(220, 229, 239),
        ButtonFill = Color.FromArgb(250, 251, 253), Line = Color.FromArgb(173, 188, 205),
        Ink = Color.FromArgb(26, 36, 51), Muted = Color.FromArgb(86, 101, 121),
        Accent = Color.FromArgb(47, 95, 208), Secondary = Color.FromArgb(30, 122, 107),
        Shade = Color.FromArgb(255, 255, 255), Shadow = Color.FromArgb(26, 36, 51),
        Error = Color.FromArgb(180, 35, 24), Berry = Color.FromArgb(215, 228, 247),
        BerrySoft = Color.FromArgb(207, 224, 247), TealDeep = Color.FromArgb(220, 235, 230),
        Gold = Color.FromArgb(167, 107, 8), Hover = Color.FromArgb(226, 234, 243),
        Selection = Color.FromArgb(199, 217, 244), SelectionInk = Color.FromArgb(26, 36, 51),
        Wall = Color.FromArgb(243, 246, 250), Mortar = Color.FromArgb(173, 188, 205),
        Shard = Color.FromArgb(173, 188, 205), ShardDim = Color.FromArgb(219, 228, 238),
        Glow = Color.FromArgb(201, 218, 240), DarkInk = Color.FromArgb(26, 36, 51),
    };

    internal static readonly UiThemeSpec Ember = new()
    {
        Id = "ember", Minimal = true, GameArt = false, Dark = true, HeadingPrefix = "",
        Canvas = Color.FromArgb(22, 19, 16), Panel = Color.FromArgb(33, 28, 24),
        PanelAlt = Color.FromArgb(43, 36, 30), Header = Color.FromArgb(26, 22, 19),
        ButtonFill = Color.FromArgb(46, 39, 32), Line = Color.FromArgb(70, 59, 50),
        Ink = Color.FromArgb(245, 236, 221), Muted = Color.FromArgb(179, 166, 150),
        Accent = Color.FromArgb(217, 119, 87), Secondary = Color.FromArgb(157, 191, 163),
        Shade = Color.FromArgb(16, 14, 12), Shadow = Color.FromArgb(10, 9, 8),
        Error = Color.FromArgb(240, 133, 122), Berry = Color.FromArgb(64, 44, 34),
        BerrySoft = Color.FromArgb(46, 35, 29), TealDeep = Color.FromArgb(30, 43, 37),
        Gold = Color.FromArgb(230, 179, 107), Hover = Color.FromArgb(45, 37, 31),
        Selection = Color.FromArgb(67, 47, 37), SelectionInk = Color.FromArgb(245, 236, 221),
        Wall = Color.FromArgb(33, 28, 24), Mortar = Color.FromArgb(70, 59, 50),
        Shard = Color.FromArgb(70, 59, 50), ShardDim = Color.FromArgb(43, 36, 30),
        Glow = Color.FromArgb(43, 28, 20), DarkInk = Color.FromArgb(26, 19, 16),
    };

    internal static readonly UiThemeSpec Mist = new()
    {
        Id = "mist", Minimal = true, GameArt = false, Dark = false, HeadingPrefix = "",
        Canvas = Color.FromArgb(232, 238, 232), Panel = Color.FromArgb(244, 247, 242),
        PanelAlt = Color.FromArgb(217, 228, 218), Header = Color.FromArgb(221, 232, 223),
        ButtonFill = Color.FromArgb(250, 251, 248), Line = Color.FromArgb(169, 191, 176),
        Ink = Color.FromArgb(31, 44, 38), Muted = Color.FromArgb(88, 110, 98),
        Accent = Color.FromArgb(63, 125, 106), Secondary = Color.FromArgb(154, 95, 82),
        Shade = Color.FromArgb(252, 253, 251), Shadow = Color.FromArgb(31, 44, 38),
        Error = Color.FromArgb(176, 69, 63), Berry = Color.FromArgb(213, 229, 218),
        BerrySoft = Color.FromArgb(207, 226, 214), TealDeep = Color.FromArgb(217, 232, 220),
        Gold = Color.FromArgb(181, 131, 58), Hover = Color.FromArgb(225, 237, 228),
        Selection = Color.FromArgb(201, 223, 208), SelectionInk = Color.FromArgb(31, 44, 38),
        Wall = Color.FromArgb(244, 247, 242), Mortar = Color.FromArgb(169, 191, 176),
        Shard = Color.FromArgb(169, 191, 176), ShardDim = Color.FromArgb(217, 228, 218),
        Glow = Color.FromArgb(200, 223, 209), DarkInk = Color.FromArgb(31, 44, 38),
    };

    internal static UiThemeSpec Current { get; private set; } = Game;
    internal static bool ReduceMotion { get; private set; }

    internal static string Normalize(string? id) => (id ?? "").Trim().ToLowerInvariant() switch
    {
        "graphite" => "graphite",
        "paper" => "paper",
        "ember" => "ember",
        "mist" => "mist",
        _ => "game",
    };

    internal static void Apply(string? themeId, bool reduceMotion = false)
    {
        string? overrideTheme = Environment.GetEnvironmentVariable("SEMANTIPATH_UI_THEME");
        string id = Normalize(string.IsNullOrWhiteSpace(overrideTheme) ? themeId : overrideTheme);
        Current = id switch
        {
            "graphite" => Graphite,
            "paper" => Paper,
            "ember" => Ember,
            "mist" => Mist,
            _ => Game,
        };
        ReduceMotion = reduceMotion || Environment.GetEnvironmentVariable("SEMANTIPATH_REDUCE_MOTION") == "1";
    }

    internal static UiThemeInfo Info(string? id)
    {
        string normalized = Normalize(id);
        return Catalog.FirstOrDefault(item => item.Id == normalized) ?? Catalog[0];
    }

    internal static string Name(string? id, bool english)
    {
        var info = Info(id);
        return english ? info.NameEn : info.NameZh;
    }

    internal static string Note(string? id, bool english)
    {
        var info = Info(id);
        return english ? info.NoteEn : info.NoteZh;
    }

    /// <summary>System motion preferences and the in-app reduce-motion switch win in all themes.</summary>
    internal static bool MotionEnabled =>
        !ReduceMotion && SystemInformation.IsMenuAnimationEnabled && !SystemInformation.HighContrast;

    /// <summary>Only the game theme performs the layered card-flip preview exchange.</summary>
    internal static bool PlayfulMotion => MotionEnabled && Current.GameArt;
}
