using System.Text.Json;

namespace SemantiPath;

internal static class LegacyRecovery
{
    /// <summary>
    /// Restores 0.5 display records without blocking startup.
    /// Failed entries stay in labels.json for a later retry; the original file is backed up once.
    /// </summary>
    internal static IReadOnlyList<string> Restore()
    {
        var errors = new List<string>();
        string file = Path.Combine(AppPaths.Data, "labels.json");
        if (!File.Exists(file)) return errors;

        JsonDocument? document;
        try { document = JsonDocument.Parse(File.ReadAllText(file)); }
        catch (Exception ex)
        {
            errors.Add("旧版显示记录无法解析，原文件已保留: " + ex.Message);
            return errors;
        }

        using (document)
        {
            if (document.RootElement.ValueKind != JsonValueKind.Object ||
                !document.RootElement.TryGetProperty("folders", out var folders) || folders.ValueKind != JsonValueKind.Object)
                return ["旧版显示记录格式无效，原文件已保留。"];

            var entries = folders.EnumerateObject().ToArray();
            if (entries.Length == 0) return errors;

            string backup = file + ".pre-0.5-backup";
            if (!File.Exists(backup)) File.Copy(file, backup);

            var pending = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
            foreach (var pair in entries)
            {
                try
                {
                    var record = pair.Value;
                    string folder = record.GetProperty("path").GetString()!;
                    if (!Directory.Exists(folder))
                    {
                        errors.Add("旧版显示记录指向不存在的目录，已保留记录: " + folder);
                        pending[pair.Name] = record.Clone();
                        continue;
                    }
                    string iniPath = Path.Combine(folder, "desktop.ini");
                    var ini = new IniDocument(IniDocument.Read(iniPath));
                    bool existed = false;
                    if (record.TryGetProperty("own", out var own) && own.ValueKind == JsonValueKind.Object)
                    {
                        existed |= own.GetProperty("iniExisted").GetBoolean();
                        ini.Set(".ShellClassInfo", "LocalizedResourceName", Value(own, "prevName"));
                        ini.Set(".ShellClassInfo", "ConfirmFileOp", Value(own, "prevOp"));
                    }
                    if (record.TryGetProperty("host", out var host) && host.ValueKind == JsonValueKind.Object)
                    {
                        existed |= host.GetProperty("iniExisted").GetBoolean();
                        foreach (var key in host.GetProperty("keys").EnumerateObject())
                            ini.Set("LocalizedFileNames", key.Value.GetProperty("name").GetString()!, Value(key.Value, "prev"));
                    }
                    bool empty = ini.Canonical().Length == 0;
                    IniDocument.Write(iniPath, !existed && empty ? null : ini.Bytes());
                    if (record.TryGetProperty("folderAttrs", out var attrs) && attrs.ValueKind == JsonValueKind.Number)
                    {
                        const FileAttributes mask = FileAttributes.ReadOnly | FileAttributes.System;
                        File.SetAttributes(folder, (File.GetAttributes(folder) & ~mask) | ((FileAttributes)attrs.GetInt32() & mask));
                    }
                    ShellNative.Notify(folder);
                }
                catch (Exception ex)
                {
                    errors.Add($"旧版显示记录 {pair.Name} 恢复失败，已保留记录: {ex.Message}");
                    pending[pair.Name] = pair.Value.Clone();
                }
            }

            AppPaths.WriteJson(file, new { version = 0, language = Value(document.RootElement, "language"), folders = pending });
        }
        return errors;
    }

    private static string? Value(JsonElement element, string key) =>
        element.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
