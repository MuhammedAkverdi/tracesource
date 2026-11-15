namespace TraceExternalObserver;

// Preparation is not an interaction. In particular LISTENER_READY precedes
// the authenticated arm acknowledgement and is not permission to send input.
internal static class TracePreparationTiming
{
    public const int PreparationBudgetMs = 120000;
    public const int OutcomeBudgetMs = 120000;

    public static int StepBudgetMs(int inputBudgetMs, bool preparesTrace)
        => Math.Clamp(inputBudgetMs, 1000, 60000) + (preparesTrace ? PreparationBudgetMs : 0);

    public static async Task<bool> ArmAsync(Func<Task> prepare, Func<bool> isArmed)
    {
        await prepare();
        return isArmed();
    }
}
