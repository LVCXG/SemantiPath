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
        var menu = new ContextMenuStrip();
        menu.Items.Add("打开 SemantiPath", null, (_, _) => ShowRequested(null));
        menu.Items.Add("恢复全部显示名", null, async (_, _) => await Operation("restore"));
        menu.Items.Add("退出并恢复原显示", null, async (_, _) => await Operation("shutdown"));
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
            if (window == null || window.IsDisposed) window = new MainWindow(controller, tray!);
            window.ShowFor(target);
        });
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
