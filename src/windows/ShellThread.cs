using System.Collections.Concurrent;

namespace SemantiPath;

internal sealed class ShellThread : IDisposable
{
    private readonly BlockingCollection<Action> work = new();
    private readonly Thread thread;
    internal ShellThread()
    {
        thread = new Thread(() => { foreach (var action in work.GetConsumingEnumerable()) action(); })
            { IsBackground = true, Name = "SemantiPath Shell" };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
    }
    internal Task<T> Run<T>(Func<T> action)
    {
        var result = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        work.Add(() => { try { result.SetResult(action()); } catch (Exception ex) { result.SetException(ex); } });
        return result.Task;
    }
    public void Dispose() { work.CompleteAdding(); thread.Join(3000); work.Dispose(); }
}
