using TraceExternalObserver;

int passed = 0;
void Check(bool condition, string name)
{
    if (!condition) throw new InvalidOperationException(name);
    passed++;
}
// Virtual time models the actual 1500-ms feedback reset without a wall-clock race.
var elapsed = 0;
Task Delay(int milliseconds) { elapsed += milliseconds; return Task.CompletedTask; }
var sampled = -1;
Task<bool> Feedback() { sampled = elapsed; return Task.FromResult(elapsed < 1500); }
var value = await PostObservationTiming.ObserveAsync(1500, 250, Feedback, Delay);
Check(value == true && sampled == 250, "TRANSIENT_FEEDBACK_MUST_BE_OBSERVED");
Check(elapsed == 1500, "INDEPENDENT_NETWORK_WINDOW_MUST_NOT_SHRINK");
elapsed = 0; sampled = -1;
value = await PostObservationTiming.ObserveAsync(1500, null, Feedback, Delay);
Check(value is null && sampled == -1 && elapsed == 1500, "LEGACY_TIMING_MUST_BE_UNCHANGED");
Check(await Feedback() == false, "HISTORICAL_LATE_CHECK_REPRODUCES_FAILURE");
elapsed = 0;
value = await PostObservationTiming.ObserveAsync(1500, 250, () => Task.FromResult(false), Delay);
Check(value == false && elapsed == 1500, "FALSE_POST_MUST_NOT_BECOME_SUCCESS");
foreach (var (window, early, observer) in new (int, int?, Func<Task<bool>>?)[]
    { (1500, -1, Feedback), (1500, 1501, Feedback), (1500, 250, null), (-1, null, Feedback) })
{
    try
    {
        await PostObservationTiming.ObserveAsync(window, early, observer, Delay);
        throw new Exception("INVALID_POST_TIMING_ACCEPTED");
    }
    catch (InvalidOperationException e) when (e.Message == "POST_OBSERVATION_WINDOW_INVALID") { passed++; }
}
elapsed = 0;
try
{
    await PostObservationTiming.ObserveAsync(1500, 250,
        () => throw new InvalidOperationException("POST_ORACLE_UNAVAILABLE"), Delay);
    throw new Exception("ORACLE_FAILURE_ACCEPTED");
}
catch (InvalidOperationException e) when (e.Message == "POST_ORACLE_UNAVAILABLE") { passed++; }
Console.WriteLine($"PASSED={passed}");
Console.WriteLine("FAILED=0");
