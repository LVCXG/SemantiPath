namespace SemantiPath;

// A background/MCP launch creates no Form and never shows an invisible window.
internal sealed class TrayContext : ApplicationContext
{
    private readonly Controller controller;
    private readonly Control dispatch = new();
    private NotifyIcon? tray;
    private MainWindow? window;
    private bool exiting;
    internal Exception? StartupFailure { get; private set; }

    internal TrayContext(Controller controller, bool headless, bool background, string? target)
    {
        this.controller = controller;
        UiThemes.Apply(controller.Settings.UiTheme, controller.Settings.ReduceMotion);
        _ = dispatch.Handle;
        controller.ShowRequested += ShowRequested;
        controller.ExitRequested += ExitRequested;
        // Publish the pipe after the message loop can service shutdown requests.
        dispatch.BeginInvoke(async () =>
        {
            try
            {
                controller.StartEndpoint();
                await controller.Initialization;
            }
            catch (Exception ex)
            {
                StartupFailure = ex;
                exiting = true;
                ExitThread();
            }
        });
        if (!headless) CreateTray();
        if (!headless && !background) ShowRequested(target);
    }

    private void CreateTray()
    {
        if (tray != null) return;
        var menu = WorkspaceTheme.WorkMenu();
        var open = WorkspaceTheme.WorkMenuItem("打开 SemantiPath", (_, _) => ShowRequested(null));
        var restore = WorkspaceTheme.WorkMenuItem("恢复全部显示名", async (_, _) => await Operation("restore"));
        var exit = WorkspaceTheme.WorkMenuItem("退出并恢复原显示", async (_, _) => await Operation("shutdown"));
        menu.Items.AddRange([open, restore, exit]);
        menu.Opening += (_, _) => restore.Enabled = controller.Enabled ||
            controller.Settings.ActiveDirectories.Count > 0 || controller.Settings.ResumeDisplay.Count > 0;
        tray = new NotifyIcon { Icon = WorkspaceTheme.LauncherIcon, Text = "SemantiPath", ContextMenuStrip = menu, Visible = true };
        tray.DoubleClick += (_, _) => ShowRequested(null);
    }

    private void ShowRequested(string? target)
    {
        if (exiting) return;
        dispatch.BeginInvoke(() =>
        {
            if (exiting) return;
            CreateTray();
            if (window == null || window.IsDisposed)
            {
                UiThemes.Apply(controller.Settings.UiTheme, controller.Settings.ReduceMotion);
                window = new MainWindow(controller, tray!);
                window.UiPreferencesChanged += RebuildWindow;
            }
            window.ShowFor(target);
        });
    }

    private void RebuildWindow()
    {
        dispatch.BeginInvoke(() =>
        {
            if (exiting) return;
            UiThemes.Apply(controller.Settings.UiTheme, controller.Settings.ReduceMotion);
            var previous = window;
            window = null;
            if (previous != null)
            {
                previous.UiPreferencesChanged -= RebuildWindow;
                if (!previous.IsDisposed) previous.CloseForExit();
                previous.Dispose();
            }
            RebuildTray();
            ShowRequested(null);
        });
    }

    private void RebuildTray()
    {
        if (tray == null) return;
        tray.Visible = false;
        tray.ContextMenuStrip?.Dispose();
        tray.Dispose();
        tray = null;
    }
    private void ExitRequested()
    {
        if (exiting) return;
        dispatch.BeginInvoke(() => { if (!exiting) { exiting = true; ExitThread(); } });
    }
    private async Task Operation(string method)
    {
        try
        {
            var result = await controller.Call(method);
            if (method == "shutdown" && !controller.QuitRequested)
            {
                AppPaths.Log("shutdown incomplete: " + System.Text.Json.JsonSerializer.Serialize(result));
                MessageBox.Show(controller.StartupError ?? "显示恢复未完成，程序和恢复资源已保留。", "SemantiPath · 恢复未完成");
                ShowRequested(null);
                return;
            }
            if (method == "shutdown" && controller.QuitRequested) ExitRequested();
            else if (tray != null) tray.Text = "SemantiPath · " + (controller.Enabled ? "已启用" : "已关闭");
        }
        catch (Exception ex) { AppPaths.Log(ex.ToString()); MessageBox.Show(ex.Message, "SemantiPath · 操作未完成"); }
    }
    protected override void ExitThreadCore()
    {
        if (window is { IsDisposed: false }) { window.CloseForExit(); window.Dispose(); }
        if (tray != null) { tray.Visible = false; tray.Dispose(); }
        controller.ShowRequested -= ShowRequested;
        controller.ExitRequested -= ExitRequested;
        dispatch.Dispose();
        base.ExitThreadCore();
    }
}
