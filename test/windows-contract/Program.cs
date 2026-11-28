using System.Text.Json;
using SemantiPath;

internal static class WindowsContract
{
    [STAThread]
    private static int Main(string[] args)
    {
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Console.InputEncoding = new System.Text.UTF8Encoding(false);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        try
        {
            if (args.Length > 0 && args[0] == "watch-layout")
            {
                Console.WriteLine("{\"ready\":true}");
                string? line;
                while ((line = Console.ReadLine()) != null)
                {
                    var state = DesktopLayout.Capture();
                    Console.WriteLine(JsonSerializer.Serialize(new { autoArrange = state.AutoArrange,
                        items = state.Items.Select(item => new { path = item.Key, x = item.Value.X, y = item.Value.Y }) }));
                }
                return 0;
            }
            if (args.Length > 0 && args[0] == "layout")
            {
                var snapshot = DesktopLayout.Capture();
                Console.WriteLine(JsonSerializer.Serialize(new { autoArrange = snapshot.AutoArrange,
                    items = snapshot.Items.Select(item => new { path = item.Key, x = item.Value.X, y = item.Value.Y }) }));
                return 0;
            }
            if (args.Length > 0 && args[0] == "restore-layout")
            {
                using var json = JsonDocument.Parse(File.ReadAllText(args[1]));
                var items = json.RootElement.GetProperty("items").EnumerateArray().ToDictionary(
                    item => item.GetProperty("path").GetString()!, item => new DesktopLayout.Point { X = item.GetProperty("x").GetInt32(), Y = item.GetProperty("y").GetInt32() }, StringComparer.OrdinalIgnoreCase);
                Console.WriteLine(JsonSerializer.Serialize(DesktopLayout.Restore(new(items, json.RootElement.GetProperty("autoArrange").GetBoolean()))));
                return 0;
            }
            if (args.Length > 0 && args[0] == "membership-guard")
            {
                var before = DesktopLayout.Capture();
                var partial = new Dictionary<string, DesktopLayout.Point>(before.Items, StringComparer.OrdinalIgnoreCase);
                partial.Remove(partial.Keys.First());
                var result = DesktopLayout.Restore(new(partial, before.AutoArrange));
                if (!result.MembershipChanged || result.Corrected != 0) throw new Exception("An incomplete snapshot must not move icons.");
                var after = DesktopLayout.Capture();
                if (before.Items.Any(item => !after.Items.TryGetValue(item.Key, out var point) || point.X != item.Value.X || point.Y != item.Value.Y))
                    throw new Exception("Membership guard changed desktop coordinates.");
                Console.WriteLine("[layout-guard] PASS: incomplete snapshots do not move icons");
                return 0;
            }
            var ini = new IniDocument(System.Text.Encoding.UTF8.GetBytes("[Other]\r\nKeep=1\r\n[LocalizedFileNames]\r\nfile.txt=Original\r\n"));
            ini.Set("LocalizedFileNames", "file.txt", "译名");
            if (ini.Get("Other", "Keep") != "1" || ini.Get("LocalizedFileNames", "file.txt") != "译名") throw new Exception("INI round trip failed.");
            ini.Set("LocalizedFileNames", "file.txt", "Original");
            var preferences = JsonSerializer.Deserialize<Preferences>("{\"displayOn\":true,\"unknown\":42}", AppPaths.Json)!;
            if (!JsonSerializer.Serialize(preferences, AppPaths.Json).Contains("unknown")) throw new Exception("Preference extension fields were discarded.");
            using var shell = new ShellThread();
            if (shell.Run(() => Thread.CurrentThread.GetApartmentState()).GetAwaiter().GetResult() != ApartmentState.STA)
                throw new Exception("Shell adapter must run in STA.");
            Console.WriteLine("[windows-contract] PASS: INI preservation, preference compatibility, STA dispatch");
            return 0;
        }
        catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
    }
}
