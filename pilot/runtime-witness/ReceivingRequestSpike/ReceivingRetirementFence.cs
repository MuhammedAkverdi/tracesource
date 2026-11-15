using System.Diagnostics;

namespace Trace.ReceivingRequestSpike;

// Scheduling fence only. The predicate and the native retirement callback own
// state; a notification or an elapsed deadline cannot supply request evidence.
internal static class ReceivingRetirementFence
{
    internal static void Wait(object sync,Func<bool> pending,TimeSpan budget)
    {
        if(!Monitor.IsEntered(sync))throw new SynchronizationLockException();
        long start=Stopwatch.GetTimestamp();
        while(pending()) {
            var remaining=budget-Stopwatch.GetElapsedTime(start);
            if(remaining<=TimeSpan.Zero)return;
            Monitor.Wait(sync,remaining);
        }
    }
}
