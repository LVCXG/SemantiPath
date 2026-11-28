using System.Text;
using System.Runtime.InteropServices;

namespace SemantiPath;

internal sealed class IniDocument
{
    [DllImport("kernel32.dll")]
    private static extern uint GetACP();

    private readonly List<string> lines;
    private readonly Encoding encoding;
    private readonly bool bom;
    internal IniDocument(byte[]? bytes)
    {
        bytes ??= [];
        bom = bytes.Length >= 2 && bytes[0] == 255 && bytes[1] == 254 ||
            bytes.Length >= 3 && bytes[0] == 239 && bytes[1] == 187 && bytes[2] == 191;
        encoding = bytes.Length >= 2 && bytes[0] == 255 && bytes[1] == 254 ? Encoding.Unicode : new UTF8Encoding(bom, true);
        string text;
        try { text = encoding.GetString(bytes); }
        catch (DecoderFallbackException) when (!bom)
        {
            Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
            encoding = Encoding.GetEncoding((int)GetACP());
            text = encoding.GetString(bytes);
        }
        text = text.TrimStart('\ufeff');
        lines = text.Replace("\r\n", "\n").Split('\n').ToList();
    }
    internal string? Get(string section, string key)
    {
        string current = "";
        foreach (string line in lines)
        {
            string text = line.Trim();
            if (text.StartsWith('[') && text.EndsWith(']')) current = text[1..^1];
            else if (current.Equals(section, StringComparison.OrdinalIgnoreCase))
            {
                int separator = text.IndexOf('=');
                if (separator >= 0 && text[..separator].Trim().Equals(key, StringComparison.OrdinalIgnoreCase))
                    return text[(separator + 1)..].Trim();
            }
        }
        return null;
    }
    internal void Set(string section, string key, string? value)
    {
        string current = "";
        int insertion = -1;
        for (int i = 0; i < lines.Count; i++)
        {
            string text = lines[i].Trim();
            if (text.StartsWith('[') && text.EndsWith(']'))
            {
                if (current.Equals(section, StringComparison.OrdinalIgnoreCase) && insertion < 0) insertion = i;
                current = text[1..^1];
                if (current.Equals(section, StringComparison.OrdinalIgnoreCase)) insertion = i + 1;
            }
            else if (current.Equals(section, StringComparison.OrdinalIgnoreCase))
            {
                int separator = text.IndexOf('=');
                if (separator >= 0 && text[..separator].Trim().Equals(key, StringComparison.OrdinalIgnoreCase))
                {
                    if (value == null) { lines.RemoveAt(i--); } else { lines[i] = key + "=" + value; return; }
                }
                insertion = i + 1;
            }
        }
        if (value == null) return;
        if (insertion < 0) { lines.Add("[" + section + "]"); insertion = lines.Count; }
        lines.Insert(insertion, key + "=" + value);
    }
    internal string Canonical()
    {
        string current = "";
        var values = new List<string>();
        foreach (string line in lines)
        {
            string text = line.Trim();
            if (text.StartsWith('[') && text.EndsWith(']')) current = text.ToLowerInvariant();
            else if (text.Length > 0) values.Add(current + "|" + text);
        }
        return string.Join("\n", values);
    }
    internal byte[] Bytes()
    {
        byte[] body = encoding.GetBytes(string.Join("\r\n", lines));
        return bom ? encoding.GetPreamble().Concat(body).ToArray() : body;
    }
    internal static void EnsureUnicode(string file)
    {
        byte[]? prior = Read(file);
        if (prior is [255, 254, ..]) return;
        var ini = new IniDocument(prior);
        var bytes = Encoding.Unicode.GetPreamble().Concat(Encoding.Unicode.GetBytes(string.Join("\r\n", ini.lines))).ToArray();
        Write(file, bytes);
    }
    // Explorer briefly holds desktop.ini while it re-reads the folder; retry instead of failing
    // the whole entry (a failed read used to surface as "关闭后签名还在").
    internal static byte[]? Read(string file)
    {
        for (int attempt = 0; ; attempt++)
        {
            try { return File.Exists(file) ? File.ReadAllBytes(file) : null; }
            catch (IOException) when (attempt < 6) { Thread.Sleep(25); }
            catch (UnauthorizedAccessException) when (attempt < 6) { Thread.Sleep(25); }
        }
    }
    internal static void Write(string file, byte[]? bytes, FileAttributes? attributes = null)
    {
        FileAttributes existing = File.Exists(file) ? File.GetAttributes(file) : FileAttributes.Normal;
        if (File.Exists(file)) File.SetAttributes(file, existing & ~(FileAttributes.ReadOnly | FileAttributes.Hidden | FileAttributes.System));
        if (bytes == null) { if (File.Exists(file)) File.Delete(file); return; }
        try { File.WriteAllBytes(file, bytes); }
        finally
        {
            if (File.Exists(file)) File.SetAttributes(file, attributes ?? (existing | FileAttributes.Hidden | FileAttributes.System));
        }
    }
}
