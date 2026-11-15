using TraceExternalObserver;

int passed = 0;
void Check(bool condition, string name)
{
    if (!condition) throw new InvalidOperationException(name);
    passed++;
}

// Reproduce LISTENER_READY while the acknowledgement Task is still pending.
var completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
var armed = true;
var reads = 0;
var wait = TracePreparationTiming.ArmAsync(() => completion.Task, () => { reads++; return armed; });
Check(!wait.IsCompleted && reads == 0, "LISTENER_READY_MUST_NOT_DISPATCH_INPUT");
completion.SetResult();
Check(await wait && reads == 1, "COMPLETED_ARM_CAN_DISPATCH");

completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
wait = TracePreparationTiming.ArmAsync(() => completion.Task, () => armed);
armed = false; // Product rejects the acknowledgement after LISTENER_READY.
completion.SetResult();
Check(!await wait, "REJECTED_ARM_MUST_NOT_REUSE_EARLY_STATE");
Check(!await TracePreparationTiming.ArmAsync(() => Task.CompletedTask, () => false), "NO_ARM_REMAINS_FALSE");
var failureReads = 0;
try
{
    await TracePreparationTiming.ArmAsync(() => Task.FromException(new InvalidOperationException("PREPARATION_FAILED")),
        () => { failureReads++; return true; });
    throw new Exception("PREPARATION_FAILURE_ACCEPTED");
}
catch (InvalidOperationException e) when (e.Message == "PREPARATION_FAILED")
{
    Check(failureReads == 0, "FAILED_TASK_MUST_NOT_OBSERVE_STALE_ARM");
}
Check(TracePreparationTiming.StepBudgetMs(30000, true) == 150000, "COLD_ARM_HAS_SEPARATE_BUDGET");
Check(TracePreparationTiming.StepBudgetMs(30000, false) == 30000, "SETUP_BUDGET_UNCHANGED");
Check(TracePreparationTiming.StepBudgetMs(int.MaxValue, true) == 180000, "BUDGET_BOUNDED_NO_OVERFLOW");
Check(TracePreparationTiming.StepBudgetMs(-1, true) == 121000, "BUDGET_LOWER_BOUND");
Check(TracePreparationTiming.OutcomeBudgetMs == 120000, "COLD_OUTCOME_HAS_SEPARATE_BUDGET");
Console.WriteLine($"PASSED={passed}");
