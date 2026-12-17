using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

namespace SemantiPath;

internal static class AppPaths
{
    public static readonly string Base = AppContext.BaseDirectory;
    public static readonly string Data = Path.GetFullPath(Environment.GetEnvironmentVariable("SEMANTIPATH_HOME") ??
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".semantipath"));
    // The desktop and its desktop.ini are shared by every instance of this user, so the controller
    // lock must not depend on the data path: two instances with different homes used to fight over
    // the same desktop.ini and resurrect labels after a switch-off.
    public static readonly string Mutex = "Local\\SemantiPath." + WindowsIdentity.GetCurrent().User!.Value + "." +
        (Environment.GetEnvironmentVariable("SEMANTIPATH_INSTANCE") ?? "Controller");
    public static readonly string Pipe = "SemantiPath." + WindowsIdentity.GetCurrent().User!.Value + "." +
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Data.ToLowerInvariant())))[..12].ToLowerInvariant();
    public static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true, WriteIndented = true };

    public static void WriteJson<T>(string path, T value)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            { JsonSerializer.Serialize(stream, value, Json); stream.Flush(true); }
            // A just-exited instance or a scanner can hold the destination briefly; retry the atomic swap.
            for (int attempt = 0; ; attempt++)
            {
                try { File.Move(temp, path, true); break; }
                catch (Exception error) when (attempt < 4 && error is IOException or UnauthorizedAccessException)
                { System.Threading.Thread.Sleep(40 * (attempt + 1)); }
            }
        }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    public static T Load<T>(string path, Func<T> empty) => File.Exists(path) ?
        JsonSerializer.Deserialize<T>(File.ReadAllText(path), Json) ?? throw new IOException("Invalid JSON: " + path) : empty();

    public static void Log(string text)
    {
        try
        {
            Directory.CreateDirectory(Data);
            string file = Path.Combine(Data, "app.log");
            if (File.Exists(file) && new FileInfo(file).Length > 1024 * 1024) File.Move(file, file + ".1", true);
            File.AppendAllText(file, DateTimeOffset.Now.ToString("O") + " " + text + "\n");
        }
        catch (Exception) { /* A log failure must not hide the original operation error. */ }
    }
}
