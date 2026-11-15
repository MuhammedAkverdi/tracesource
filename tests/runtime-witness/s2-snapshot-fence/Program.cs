using System.Diagnostics;
using System.Text.Json;
using Trace.ReceivingRequestSpike;

int passed=0,failed=0;
var failures=new List<string>();
void Check(bool valid,string code){if(valid)passed++;else {failed++;failures.Add(code);}}
var sync=new object();
bool pending=true,revoked=false;
bool completed=false;
int checks=0;
using var repeated=new ManualResetEventSlim();
Task writer;
lock(sync) {
    writer=Task.Run(()=> {
        lock(sync){Monitor.PulseAll(sync);}
        if(!repeated.Wait(TimeSpan.FromSeconds(2)))throw new TimeoutException();
        lock(sync){completed=true;pending=false;Monitor.PulseAll(sync);}
    });
    ReceivingRetirementFence.Wait(sync,()=> {
        if(++checks==2)repeated.Set();
        return pending;
    },TimeSpan.FromSeconds(2));
    Check(Monitor.IsEntered(sync),"wait_reacquires_same_lock");
    Check(checks>=3&&completed&&!pending,"early_notification_cannot_finish_pending_retirement");
}
await writer.WaitAsync(TimeSpan.FromSeconds(2));

lock(sync) {
    pending=true;completed=false;
    var timer=Stopwatch.StartNew();
    ReceivingRetirementFence.Wait(sync,()=>pending,TimeSpan.FromMilliseconds(25));
    Check(timer.Elapsed<TimeSpan.FromSeconds(1),"pending_retirement_deadline_is_bounded");
    Check(pending&&!completed,"timeout_does_not_promote_pending_state");
}
lock(sync) {
    writer=Task.Run(()=> {lock(sync){revoked=true;Monitor.PulseAll(sync);}});
    ReceivingRetirementFence.Wait(sync,()=>pending&&!revoked,TimeSpan.FromSeconds(2));
    Check(revoked&&pending&&!completed,"revocation_stops_wait_without_completion");
}
await writer.WaitAsync(TimeSpan.FromSeconds(2));
lock(sync) {
    var timer=Stopwatch.StartNew();
    ReceivingRetirementFence.Wait(sync,()=>false,TimeSpan.FromSeconds(2));
    Check(timer.Elapsed<TimeSpan.FromMilliseconds(250),"empty_retirement_set_does_not_wait");
    pending=true;completed=false;
    ReceivingRetirementFence.Wait(sync,()=>pending,TimeSpan.Zero);
    Check(pending&&!completed,"zero_budget_preserves_pending_state");
}
bool rejected=false;
try {ReceivingRetirementFence.Wait(sync,()=>false,TimeSpan.Zero);}catch(SynchronizationLockException){rejected=true;}
Check(rejected,"unowned_monitor_rejected");
Console.WriteLine(JsonSerializer.Serialize(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,
    scope="RETIREMENT_SCHEDULING_ONLY",authority="NONE",confirmedClaims=0,wrongConfirmed=0}));
return failed==0?0:1;
