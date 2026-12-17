using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace SemantiPath;

internal sealed class CoreWorker : IDisposable
{
    private Process? process;
    private readonly SemaphoreSlim queue = new(1);
    private readonly System.Threading.Timer idle;
    private readonly long idleMs;
    private long lastUse = Environment.TickCount64;
    private int sequence;

    public CoreWorker()
    {
        string? configured = Environment.GetEnvironmentVariable("SEMANTIPATH_WORKER_IDLE_MS");
        idleMs = long.TryParse(configured, out long value) && value >= 5000 ? value : 20000;
        // One-shot: no periodic wake-up while idle. The timer is armed after each
        // call and disarms itself once the worker process has been released.
        idle = new System.Threading.Timer(_ => ReleaseIdle(), null, Timeout.Infinite, Timeout.Infinite);
    }

    internal int? ProcessId
    {
        get { try { return process is { HasExited: false } ? process.Id : null; } catch (InvalidOperationException) { return null; } }
    }

    private void Start()
    {
        if (process is { HasExited: false }) return;
        process?.Dispose();
        string node = Path.Combine(AppPaths.Base, "runtime", "node.exe");
        string worker = Path.Combine(AppPaths.Base, "app", "src", "core", "worker.js");
        if (!File.Exists(node) || !File.Exists(worker)) throw new FileNotFoundException("Application runtime is incomplete. Reinstall SemantiPath.");
        var start = new ProcessStartInfo(node) { UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = new UTF8Encoding(false), StandardErrorEncoding = new UTF8Encoding(false),
            StandardInputEncoding = new UTF8Encoding(false), WorkingDirectory = AppPaths.Base };
        start.ArgumentList.Add(worker);
        start.Environment["SEMANTIPATH_HOME"] = AppPaths.Data;
        start.Environment["SEMANTIPATH_APP"] = Path.Combine(AppPaths.Base, "SemantiPath.exe");
        start.Environment["SEMANTIPATH_NODE"] = Path.Combine(AppPaths.Base, "runtime", "node.exe");
        start.Environment["SEMANTIPATH_MCP_SERVER"] = Path.Combine(AppPaths.Base, "app", "src", "mcp", "server.js");
        start.Environment["SEMANTIPATH_CODEBUDDY_HOOK"] = Path.Combine(AppPaths.Base, "app", "src", "adapters", "codebuddy-cli-hook.mjs");
        process = Process.Start(start) ?? throw new IOException("Cannot start the signature worker.");
        process.ErrorDataReceived += (_, args) => { if (args.Data != null) AppPaths.Log("worker: " + args.Data); };
        process.BeginErrorReadLine();
    }

    public async Task<JsonElement> Call(string method, object? args = null)
    {
        await queue.WaitAsync();
        try
        {
            idle.Change(Timeout.Infinite, Timeout.Infinite);
            Start();
            int id = ++sequence;
            await process!.StandardInput.WriteLineAsync(JsonSerializer.Serialize(new { id, method, @params = args ?? new { } }));
            await process.StandardInput.FlushAsync();
            JsonElement reply;
            try
            {
                string? line = await process.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(60));
                if (line == null) throw new IOException("Signature worker disconnected.");
                using var response = JsonDocument.Parse(line);
                reply = response.RootElement.Clone();
                if (reply.GetProperty("id").GetInt32() != id) throw new IOException("Worker response ID mismatch.");
            }
            catch
            {
                try { Stop(); } catch (Exception ex) { AppPaths.Log("worker reset: " + ex.Message); }
                throw;
            }
            if (reply.TryGetProperty("error", out var error)) throw new IOException(error.GetProperty("message").GetString());
            return reply.GetProperty("result");
        }
        finally
        {
            Interlocked.Exchange(ref lastUse, Environment.TickCount64);
            if (process is { HasExited: false }) idle.Change(idleMs, Timeout.Infinite);
            queue.Release();
        }
    }

    private void Stop()
    {
        if (process == null) return;
        try
        {
            process.StandardInput.Close();
            if (!process.WaitForExit(3000)) process.Kill(true);
        }
        catch (InvalidOperationException) { }
        finally { process.Dispose(); process = null; }
    }
    private void ReleaseIdle()
    {
        if (!queue.Wait(0)) return;
        try
        {
            if (process is not { HasExited: false }) return;
            long remaining = idleMs - (Environment.TickCount64 - Interlocked.Read(ref lastUse));
            if (remaining > 0) { idle.Change(remaining, Timeout.Infinite); return; }
            Stop();
        }
        catch (Exception ex) { AppPaths.Log("idle worker: " + ex.Message); }
        finally { queue.Release(); }
    }
    public void Dispose()
    {
        queue.Wait();
        try { idle.Dispose(); Stop(); } finally { queue.Release(); }
    }
}
