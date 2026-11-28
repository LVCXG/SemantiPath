using System.Text.Json;

namespace SemantiPath;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        Directory.CreateDirectory(AppPaths.Data);
        // 单一控制器:桌面与 desktop.ini 是用户级共享资源,不能按数据目录分裂成多个实例。
        using var singleInstance = new Mutex(true, AppPaths.Mutex, out bool first);
        string? target = args.Length >= 2 && args[0] == "--sign" ? args[1] : null;
        if (!first)
        {
            try
            {
                string method = args.Contains("--restore") || args.Contains("--shutdown") ? "shutdown" :
                    args.Contains("--headless") || args.Contains("--background") ? "status" : "show";
                var result = Controller.Send(method, new { path = target, forgetDisplay = args.Contains("--restore") }).GetAwaiter().GetResult();
                if (method == "shutdown" && (!result.TryGetProperty("success", out var success) || !success.GetBoolean())) return 2;
                return 0;
            }
            catch (Exception ex) { AppPaths.Log(ex.ToString()); if (!args.Contains("--headless") && !args.Contains("--shutdown")) MessageBox.Show("SemantiPath: " + ex.Message, "SemantiPath"); return 1; }
        }
        try
        {
            if (args.Contains("--restore") || args.Contains("--shutdown"))
            {
                if (args.Contains("--restore") && File.Exists(Path.Combine(AppPaths.Data, "tray.json")))
                {
                    string settingsPath = Path.Combine(AppPaths.Data, "tray.json");
                    var settings = AppPaths.Load(settingsPath, () => new Preferences());
                    settings.ResumeDisplay.Clear();
                    AppPaths.WriteJson(settingsPath, settings);
                }
                var legacyErrors = LegacyRecovery.Restore();
                if (legacyErrors.Count > 0) AppPaths.Log("legacy recovery: " + string.Join("; ", legacyErrors));
                var restore = new DisplayManager().Restore();
                using var result = JsonDocument.Parse(JsonSerializer.Serialize(restore));
                if (!result.RootElement.GetProperty("success").GetBoolean())
                {
                    AppPaths.Log("restore failed: " + JsonSerializer.Serialize(restore));
                    // --shutdown runs from the installer and scripts; a modal box there would hang them.
                    if (args.Contains("--shutdown")) return 2;
                    MessageBox.Show("部分显示名无法恢复。恢复记录和资源已保留在 " + AppPaths.Data, "SemantiPath · 恢复未完成");
                    return 2;
                }
                return 0;
            }
            using var controller = new Controller();
            using var context = new TrayContext(controller, args.Contains("--headless"), args.Contains("--background"), target);
            Application.Run(context);
            if (context.StartupFailure is Exception error) throw new IOException(error.Message, error);
            return 0;
        }
        catch (Exception ex)
        {
            AppPaths.Log(ex.ToString());
            if (!args.Contains("--headless")) MessageBox.Show("SemantiPath 无法启动：\n" + ex.Message + "\n\n恢复记录保留在 " + AppPaths.Data, "SemantiPath", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        finally { singleInstance.ReleaseMutex(); }
    }
}
