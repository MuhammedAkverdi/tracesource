namespace TraceExternalObserver;

// A transient UI check is sampled while network observation keeps its full window.
internal static class PostObservationTiming
{
    internal static async Task<bool?> ObserveAsync(int windowMs, int? postObserveMs,
        Func<Task<bool>>? observe, Func<int, Task>? delay = null)
    {
        if (windowMs < 0 || postObserveMs is int early &&
            (early < 0 || early > windowMs || observe is null))
            throw new InvalidOperationException("POST_OBSERVATION_WINDOW_INVALID");
        delay ??= milliseconds => Task.Delay(milliseconds);
        if (postObserveMs is not int at)
        {
            await delay(windowMs);
            return null; // Legacy caller checks Post after the network window.
        }
        await delay(at);
        var value = await observe!();
        await delay(windowMs - at);
        return value;
    }
}
