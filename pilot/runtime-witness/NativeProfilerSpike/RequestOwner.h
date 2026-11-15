// Opt-in native ancestry only. This is NOT a server-parser/request certificate.
// IDs come from actual selected CLR invocation frames, never application events.
enum { OwnerRoot=1, OwnerDescendant=2, OwnerAbsent=3, OwnerAmbiguous=4 };
enum { OwnerOpen=1, OwnerClosed=2, OwnerInvalid=3 };
struct RequestOwnerRoot { uint64_t invocation; uint32_t state, outcome; };
struct RequestOwnerRecord { Event event; uint64_t owner; uint32_t relation, lifetime; };
static_assert(sizeof(RequestOwnerRecord)==56, "Identity-only owner ABI");
static uint32_t requestOwnerTarget, requestOwnerCount;
static RequestOwnerRoot requestOwners[256];
// Same index/sequence as the original event ring; no second ordering channel.
static uint32_t requestOwnerIndices[8192];
static volatile LONG requestOwnerFault;
static bool LoadRequestOwner() {
    char option[16]={}; DWORD length=GetEnvironmentVariableA("TRACE_RW_SPIKE_REQUEST_TARGET",option,sizeof(option));
    if(!length) return true; // Existing native profile is unchanged by default.
    if(length>=sizeof(option)) return false;
    uint32_t target=0;
    for(DWORD i=0;i<length;i++) {
        if(option[i]<'0'||option[i]>'9') return false;
        target=target*10+static_cast<uint32_t>(option[i]-'0');
        if(target>targetCount) return false;
    }
    if(!target || option[0]=='0') return false;
    requestOwnerTarget=target; return true;
}
extern "C" __declspec(dllexport) uint64_t SpikeCurrentRequestOwner() {
    DWORD saved=GetLastError();uint64_t result=0;
    auto* thread=RecordingNow() && requestOwnerTarget && !requestOwnerFault ? CurrentThread(false) : nullptr;
    if(thread && thread->depth) {
        uint64_t owner=thread->frames[thread->depth-1].owner;
        if(owner) {
            if(asyncEnabled || callsiteExact) AcquireSRWLockShared(&eventLock);
            else if(!TryAcquireSRWLockShared(&eventLock)) { SetLastError(saved);return 0; }
            if(owner<=requestOwnerCount && requestOwners[owner-1].state==OwnerOpen) result=requestOwners[owner-1].invocation;
            ReleaseSRWLockShared(&eventLock);
        }
    }
    SetLastError(saved);return result;
}
// Called only under eventLock, with the actual CLR TLS parent copied by Enter.
static void RequestOwnerAppend(Frame& frame,uint32_t phase,uint32_t outcome,uint32_t index) {
    if(!requestOwnerTarget || requestOwnerFault) return;
    if(phase==Start && frame.target==requestOwnerTarget) {
        if(requestOwnerCount==256) { InterlockedExchange(&requestOwnerFault,Capacity); return; }
        bool nested=frame.owner!=0;
        if(nested) requestOwners[frame.owner-1].state=OwnerInvalid;
        frame.owner=++requestOwnerCount;
        requestOwners[frame.owner-1]={frame.invocation,nested ? OwnerInvalid : OwnerOpen,Normal};
    }
    requestOwnerIndices[index]=frame.owner;
    if(phase==Stop && frame.target==requestOwnerTarget) {
        if(!frame.owner || frame.owner>requestOwnerCount) { InterlockedExchange(&requestOwnerFault,Stack); return; }
        auto& root=requestOwners[frame.owner-1];
        if(root.invocation!=frame.invocation || root.state==OwnerClosed) { InterlockedExchange(&requestOwnerFault,Stack); return; }
        if(root.state==OwnerOpen) root.state=OwnerClosed;
        root.outcome=outcome;
    }
}
extern "C" __declspec(dllexport) uint32_t SpikeOwnerState() {
    if(!requestOwnerTarget) return 0;
    if(!RecordingNow() || InterlockedCompareExchange(&requestOwnerFault,0,0)) return 2;
    return 1;
}
extern "C" __declspec(dllexport) uint32_t SpikeOwnerFault() {
    return InterlockedCompareExchange(&requestOwnerFault,0,0);
}
extern "C" __declspec(dllexport) uint32_t SpikeOwnerRead(RequestOwnerRecord* destination,uint32_t capacity) {
    if(!destination || capacity>8192 || SpikeOwnerState()!=1) return 0;
    if(asyncEnabled || callsiteExact) AcquireSRWLockShared(&eventLock);
    else if(!TryAcquireSRWLockShared(&eventLock)) return 0;
    uint32_t count=eventCount;
    if(capacity<count) { ReleaseSRWLockShared(&eventLock); return 0; }
    for(uint32_t i=0;i<count;i++) {
        auto& record=destination[i]; record={}; record.event=events[i];
        uint32_t owner=requestOwnerIndices[i];
        if(!owner) { record.relation=OwnerAbsent; continue; }
        if(owner>requestOwnerCount) { InterlockedExchange(&requestOwnerFault,Stack); break; }
        const auto& root=requestOwners[owner-1];
        record.owner=root.invocation; record.lifetime=root.state;
        record.relation=root.state==OwnerInvalid ? OwnerAmbiguous :
            record.event.invocation==root.invocation ? OwnerRoot : OwnerDescendant;
    }
    ReleaseSRWLockShared(&eventLock);
    return SpikeOwnerState()==1 ? count : 0;
}
