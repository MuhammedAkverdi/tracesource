// Experimental CLR builder-return -> box-receiver identity. NOT request authority.
// Addresses never cross this DLL. Relocation uses actual CLR generation/ranges.
struct AsyncArgumentRange { UINT_PTR address; ULONG length; };
struct AsyncArguments { ULONG count,totalSize; AsyncArgumentRange ranges[1]; };
static_assert(sizeof(AsyncArgumentRange)==16,"ELT2 x64 argument ABI");
static const GUID AsyncInfo2={0xcc0935cd,0xa518,0x487d,{0xb0,0xbb,0xa9,0x32,0x14,0xe6,0x54,0x78}};
static IUnknown* asyncInfo;
static uint32_t asyncBuilderTarget,asyncBoxTargets[2];
static uint32_t asyncCompletionTarget;
static bool asyncKickoffTargets[65];
static volatile LONG asyncFault,asyncTracking;
static volatile LONG asyncGcActive;
static bool asyncFullGc;
static uint32_t asyncGcCount,asyncGcMoves,asyncGcRetired;
static HRESULT asyncBoundsResult;static ULONG asyncBoundsCount;static uint32_t asyncGenerationCount;
static uint32_t asyncEpoch=1;
struct AsyncBox { UINT_PTR address; uint64_t id,owner; bool invalid; UINT_PTR gcAddress; uint32_t gcSeen; bool collected,completed; };
static AsyncBox asyncBoxes[1024];
static uint32_t asyncBoxCount;
static uint64_t asyncBoxIdentity;
struct AsyncRecord { Event event; uint64_t owner,box; uint32_t relation,reserved; };
static_assert(sizeof(AsyncRecord)==64,"Opaque identity-only async ABI");
static AsyncRecord asyncRecords[8192];
// eventLock held. Retired opaque IDs are never recycled; invalid old records
// remain tombstones even when their registry slot is used by a new object.
static void AsyncInvalidate(AsyncBox& box) {
    box.invalid=true;box.address=0;asyncGcRetired++;
    for(uint32_t i=0;i<eventCount;i++) if(asyncRecords[i].box==box.id) {
        asyncRecords[i].owner=0;asyncRecords[i].relation=4;
    }
}
static void AsyncFail(LONG code) { InterlockedCompareExchange(&asyncFault,code,0); }
static bool AsyncIsBoxTarget(uint32_t target) {
    return asyncEnabled && (target==asyncBoxTargets[0] || target==asyncBoxTargets[1]);
}
static bool InitializeAsyncLineage(IUnknown* runtime) {
    char option[48]={};DWORD length=GetEnvironmentVariableA("TRACE_RW_SPIKE_ASYNC_TARGETS",option,sizeof(option));
    if(!length) return GetEnvironmentVariableA("TRACE_RW_SPIKE_ASYNC_TASK_TARGETS",nullptr,0)==0;
    if(length>=sizeof(option) || !requestOwnerTarget) return false;
    uint32_t values[3]={},part=0;
    for(DWORD i=0;i<length;i++) {
        char c=option[i];
        if(c==',') { if(!values[part] || part==2) return false;part++;continue; }
        if(c<'0'||c>'9' || (!values[part] && c=='0')) return false;
        values[part]=values[part]*10+static_cast<uint32_t>(c-'0');
        if(values[part]>targetCount) return false;
    }
    if(part!=2 || !values[2] || values[0]==values[1] || values[0]==values[2] || values[1]==values[2]) return false;
    for(auto target:values) if(target==requestOwnerTarget) return false;
    char gcOption[8]={};DWORD gcLength=GetEnvironmentVariableA("TRACE_RW_SPIKE_ASYNC_GC",gcOption,sizeof(gcOption));
    if(gcLength) {if(gcLength!=4 || memcmp(gcOption,"full",4)) return false;asyncFullGc=true;}
    if(FAILED(runtime->QueryInterface(AsyncInfo2,reinterpret_cast<void**>(&asyncInfo)))) return false;
    asyncBuilderTarget=values[0];asyncBoxTargets[0]=values[1];asyncBoxTargets[1]=values[2];asyncEnabled=true;
    // Optional Task identity lane: completion target followed by kickoff targets.
    // The host must separately verify these indices against pinned metadata.
    char taskOption[256]={};DWORD taskLength=GetEnvironmentVariableA("TRACE_RW_SPIKE_ASYNC_TASK_TARGETS",taskOption,sizeof(taskOption));
    if(taskLength) {
        if(taskLength>=sizeof(taskOption))return false;
        uint32_t target=0,part=0;
        for(DWORD i=0;i<=taskLength;i++) {
            char c=taskOption[i];
            if(c==','||c==0) {
                if(!target||target==requestOwnerTarget||target==asyncBuilderTarget||AsyncIsBoxTarget(target))return false;
                if(!part)asyncCompletionTarget=target;
                else {
                    if(target==asyncCompletionTarget||asyncKickoffTargets[target])return false;
                    asyncKickoffTargets[target]=true;
                }
                part++;target=0;continue;
            }
            if(c<'0'||c>'9'||(!target&&c=='0'))return false;
            target=target*10+static_cast<uint32_t>(c-'0');
            if(target>targetCount)return false;
        }
        if(part<2)return false;
    }
    return true;
}
// ICorProfilerInfo2::GetObjectGeneration (slot55), pinned x64 ABI.
struct AsyncGenerationRange { uint32_t generation; UINT_PTR start,length,reservedLength; };
static_assert(sizeof(AsyncGenerationRange)==32,"CLR generation range ABI");
static HRESULT STDMETHODCALLTYPE AsyncGarbageCollectionStarted(void*,int count,BOOL* collected,int) {
    if(!asyncEnabled) return S_OK;
    if(!asyncFullGc) {
        if(InterlockedCompareExchange(&asyncTracking,0,0)) AsyncFail(Unload);
        else {
            AcquireSRWLockExclusive(&eventLock);
            SecureZeroMemory(asyncBoxes,sizeof(asyncBoxes));asyncBoxCount=0;asyncEpoch++;
            ReleaseSRWLockExclusive(&eventLock);
        }
        return S_OK;
    }
    if(InterlockedCompareExchange(&asyncGcActive,1,0)) {AsyncFail(Abi);return S_OK;}
    // CLR generation bounds describe the last collection and may exclude
    // objects allocated since it. Query each actual pre-GC object instead.
    UINT_PTR addresses[1024]={};AsyncGenerationRange generations[1024]={};HRESULT results[1024]={};
    AcquireSRWLockExclusive(&eventLock);
    uint32_t boxes=asyncBoxCount;
    for(uint32_t i=0;i<boxes;i++) {
        // A successfully completed Task no longer needs a heap address.
        // Its immutable observation stays readable after collection/slot reuse.
        if(asyncBoxes[i].address&&asyncBoxes[i].completed) {asyncBoxes[i].address=0;asyncGcRetired++;}
        addresses[i]=asyncBoxes[i].address;
    }
    ReleaseSRWLockExclusive(&eventLock);
    using Generation=HRESULT (STDMETHODCALLTYPE*)(IUnknown*,UINT_PTR,AsyncGenerationRange*);
    auto generation=reinterpret_cast<Generation>((*reinterpret_cast<void***>(asyncInfo))[55]);
    asyncBoundsCount=0;asyncBoundsResult=S_OK;
    for(uint32_t i=0;i<boxes;i++)if(addresses[i]) {
        results[i]=generation(asyncInfo,addresses[i],&generations[i]);asyncBoundsCount++;
        if(FAILED(results[i]))asyncBoundsResult=results[i];
    }
    asyncGenerationCount=static_cast<uint32_t>(count);
    bool valid=count>=3&&count<=5&&collected;
    AcquireSRWLockExclusive(&eventLock);
    for(uint32_t i=0;i<boxes;i++) {
        auto& box=asyncBoxes[i];box.gcAddress=0;box.gcSeen=0;box.collected=false;
        if(!box.address)continue;
        const auto& r=generations[i];
        if(!valid||box.address!=addresses[i]||FAILED(results[i])||r.generation>4) {AsyncInvalidate(box);continue;}
        uint32_t index=r.generation<static_cast<uint32_t>(count)?r.generation:2;
        box.collected=index<static_cast<uint32_t>(count)&&collected[index];
    }
    ReleaseSRWLockExclusive(&eventLock);return S_OK;
}
// Match pre-GC addresses only. Uncollected generations keep the independently
// classified address; collected generations require one actual CLR range.
static HRESULT AsyncGcRanges(ULONG count,UINT_PTR* oldStarts,UINT_PTR* newStarts,ULONG* lengths) {
    if(!asyncEnabled || !asyncFullGc || asyncFault) return S_OK;
    if(!asyncGcActive) {AsyncFail(Abi);return S_OK;}
    AcquireSRWLockExclusive(&eventLock);
    if(count&&(!oldStarts||!lengths)) {
        for(uint32_t i=0;i<asyncBoxCount;i++)if(asyncBoxes[i].address&&asyncBoxes[i].collected)AsyncInvalidate(asyncBoxes[i]);
    } else for(ULONG range=0;range<count;range++) {
        UINT_PTR old=oldStarts[range],next=newStarts ? newStarts[range] : old;
        ULONG length=lengths[range];
        if(!old||!next||!length||old>UINTPTR_MAX-length||next>UINTPTR_MAX-length) {
            for(uint32_t i=0;i<asyncBoxCount;i++)if(asyncBoxes[i].address&&asyncBoxes[i].collected)AsyncInvalidate(asyncBoxes[i]);
            break;
        }
        for(uint32_t i=0;i<asyncBoxCount;i++) {
            auto& box=asyncBoxes[i];
            if(!box.address||box.address<old||box.address-old>=length)continue;
            if(box.gcSeen++) {AsyncInvalidate(box);continue;}
            box.gcAddress=next+(box.address-old);
        }
    }
    ReleaseSRWLockExclusive(&eventLock);return S_OK;
}
static HRESULT STDMETHODCALLTYPE AsyncMovedReferences(void*,ULONG count,UINT_PTR* oldStarts,UINT_PTR* newStarts,ULONG* lengths) {
    if(count&&!newStarts) {
        if(asyncEnabled&&asyncFullGc) {
            AcquireSRWLockExclusive(&eventLock);
            for(uint32_t i=0;i<asyncBoxCount;i++)if(asyncBoxes[i].address&&asyncBoxes[i].collected)AsyncInvalidate(asyncBoxes[i]);
            ReleaseSRWLockExclusive(&eventLock);
        }
        return S_OK;
    }
    return AsyncGcRanges(count,oldStarts,newStarts,lengths);
}
static HRESULT STDMETHODCALLTYPE AsyncSurvivingReferences(void*,ULONG count,UINT_PTR* starts,ULONG* lengths) {
    return AsyncGcRanges(count,starts,nullptr,lengths);
}
static HRESULT STDMETHODCALLTYPE AsyncGarbageCollectionFinished(void*) {
    if(!asyncEnabled||!asyncFullGc||asyncFault)return S_OK;
    if(!asyncGcActive) {AsyncFail(Abi);return S_OK;}
    AcquireSRWLockExclusive(&eventLock);
    for(uint32_t i=0;i<asyncBoxCount;i++) {
        auto& box=asyncBoxes[i];if(!box.address)continue;
        if(!box.gcSeen) {if(box.collected)AsyncInvalidate(box);continue;}
        if(box.gcSeen!=1||!box.gcAddress) {AsyncInvalidate(box);continue;}
        if(box.address!=box.gcAddress)asyncGcMoves++;
        box.address=box.gcAddress;
    }
    for(uint32_t i=0;i<asyncBoxCount;i++) for(uint32_t j=0;j<i;j++)
        if(asyncBoxes[i].address&&asyncBoxes[i].address==asyncBoxes[j].address) {AsyncInvalidate(asyncBoxes[i]);AsyncInvalidate(asyncBoxes[j]);}
    asyncGcCount++;ReleaseSRWLockExclusive(&eventLock);InterlockedExchange(&asyncGcActive,0);return S_OK;
}
static void AsyncLineageReceiver(Frame& frame,UINT_PTR receiver) {
    if((!AsyncIsBoxTarget(frame.target)&&frame.target!=asyncCompletionTarget) || asyncFault) return;
    // Execute only while eventLock pins the address registry against other hooks.
    if(!receiver) {AsyncFail(Abi);return;}
    AcquireSRWLockShared(&eventLock);
    frame.asyncEpoch=asyncEpoch;
    bool found=false;
    for(uint32_t i=0;i<asyncBoxCount;i++) if(asyncBoxes[i].address==receiver) {
        const auto& box=asyncBoxes[i];found=true;frame.asyncBox=box.id;
        frame.asyncOwner=box.invalid ? 0 : box.owner;
        // A foreign native request window cannot inherit this box's candidate.
        if(frame.owner && frame.owner!=box.owner) frame.asyncOwner=0;
        break;
    }
    // An unknown box drops ancestry instead of borrowing a ambient native owner.
    if(!found) {frame.asyncOwner=0;frame.asyncBox=0;}
    ReleaseSRWLockShared(&eventLock);
}
static void AsyncLineageAppend(Frame& frame,uint32_t phase,uint32_t outcome,uint32_t index) {
    if(!asyncEnabled || asyncFault) return;
    if(frame.asyncEpoch && frame.asyncEpoch!=asyncEpoch) {frame.asyncOwner=0;frame.asyncBox=0;}
    frame.asyncEpoch=asyncEpoch;
    if(frame.target==requestOwnerTarget && phase==Start) {
        // A fresh parser occurrence may run inside an older CLR box. That box
        // is not the new request's kickoff/MoveNext identity, valid or invalid.
        frame.asyncOwner=frame.invocation;frame.asyncBox=0;
    }
    auto& record=asyncRecords[index];record={};record.event=events[index];
    record.owner=frame.asyncOwner;record.box=frame.asyncBox;
    record.reserved=asyncEpoch;
    record.relation=record.owner ? 1 : 3; // candidate or absent; never CONFIRMED.
    if(record.box) {
        bool invalid=false;
        for(uint32_t i=0;i<asyncBoxCount;i++)if(asyncBoxes[i].id==record.box&&asyncBoxes[i].invalid)invalid=true;
        for(uint32_t i=0;i<index&&!invalid;i++)if(asyncRecords[i].box==record.box&&asyncRecords[i].relation==4)invalid=true;
        if(invalid) {record.owner=0;record.relation=4;}
    }
    if(phase==Stop&&frame.target==asyncCompletionTarget&&outcome==Normal&&frame.asyncBox)
        for(uint32_t i=0;i<asyncBoxCount;i++)if(asyncBoxes[i].id==frame.asyncBox)asyncBoxes[i].completed=true;
    if(frame.owner && requestOwners[frame.owner-1].state==OwnerInvalid) {record.owner=0;record.relation=4;}
}
static void AsyncLineageBuilderReturn(UINT_PTR address) {
    if(!asyncEnabled || asyncFault) return;
    auto* thread=CurrentThread(false);
    if(!address || !thread || !thread->depth || thread->frames[thread->depth-1].target!=asyncBuilderTarget) {AsyncFail(Abi);return;}
    auto& frame=thread->frames[thread->depth-1];
    AcquireSRWLockExclusive(&eventLock);
    AsyncBox* box=nullptr;
    for(uint32_t i=0;i<asyncBoxCount;i++) if(asyncBoxes[i].address==address) {box=&asyncBoxes[i];break;}
    if(!box) {
        // Only a successfully completed Task or a GC-retired instance may
        // release a slot. Capacity does not poison already admitted objects.
        for(uint32_t i=0;i<asyncBoxCount;i++)if(!asyncBoxes[i].address||asyncBoxes[i].completed) {box=&asyncBoxes[i];break;}
        if(!box&&asyncBoxCount<1024)box=&asyncBoxes[asyncBoxCount++];
        if(box)*box={address,++asyncBoxIdentity,frame.asyncOwner,false,0,0,false,false};
        else {frame.asyncOwner=0;frame.asyncBox=0;}
    } else if(box->owner!=frame.asyncOwner) box->invalid=true;
    if(box) {frame.asyncBox=box->id;frame.asyncEpoch=asyncEpoch;if(box->invalid) frame.asyncOwner=0;}
    if(frame.asyncOwner) InterlockedExchange(&asyncTracking,1);
    ReleaseSRWLockExclusive(&eventLock);
}
// The kickoff's returned Task must be the actual builder-created box instance.
// No Task address leaves the DLL and an unknown/foreign return borrows nothing.
static void AsyncLineageKickoffReturn(uint32_t target,UINT_PTR address) {
    if(!asyncEnabled||asyncFault||target>64||!asyncKickoffTargets[target])return;
    auto* thread=CurrentThread(false);
    if(!thread||!thread->depth||thread->frames[thread->depth-1].target!=target) {AsyncFail(Abi);return;}
    auto& frame=thread->frames[thread->depth-1];
    uint64_t owner=frame.asyncOwner;frame.asyncBox=0;
    AcquireSRWLockShared(&eventLock);
    for(uint32_t i=0;i<asyncBoxCount;i++) {
        const auto& box=asyncBoxes[i];
        if(address&&box.address==address&&!box.invalid&&box.owner==owner&&owner) {
            frame.asyncBox=box.id;frame.asyncEpoch=asyncEpoch;break;
        }
    }
    if(!frame.asyncBox)frame.asyncOwner=0;
    ReleaseSRWLockShared(&eventLock);
}
extern "C" __declspec(dllexport) uint32_t SpikeAsyncState() {
    if(!asyncEnabled) return 0;
    return RecordingNow() && !asyncFault && !requestOwnerFault && !asyncGcActive ? 1 : 2;
}
extern "C" __declspec(dllexport) uint32_t SpikeAsyncFault() { return InterlockedCompareExchange(&asyncFault,0,0); }
extern "C" __declspec(dllexport) uint32_t SpikeAsyncGenerationCount() {return asyncGenerationCount;}
extern "C" __declspec(dllexport) uint32_t SpikeAsyncBoundsResult() {return static_cast<uint32_t>(asyncBoundsResult);}
extern "C" __declspec(dllexport) uint32_t SpikeAsyncBoundsCount() {return asyncBoundsCount;}
extern "C" __declspec(dllexport) uint32_t SpikeAsyncGcCount() {return asyncGcCount;}
extern "C" __declspec(dllexport) uint32_t SpikeAsyncGcMoves() {return asyncGcMoves;}
extern "C" __declspec(dllexport) uint32_t SpikeAsyncGcRetired() {return asyncGcRetired;}
extern "C" __declspec(dllexport) uint32_t SpikeAsyncRead(AsyncRecord* destination,uint32_t capacity) {
    if(!destination || capacity>8192 || SpikeAsyncState()!=1) return 0;
    // Async snapshots share the exact-mode owner reader's bounded lock. A
    // concurrent append must not silently erase an already observed box/root.
    AcquireSRWLockShared(&eventLock);
    uint32_t count=eventCount;
    if(capacity<count) {ReleaseSRWLockShared(&eventLock);return 0;}
    for(uint32_t i=0;i<count;i++) {
        destination[i]=asyncRecords[i];auto& record=destination[i];
        if(record.reserved!=asyncEpoch) {record.owner=0;record.box=0;record.relation=3;continue;}
        for(uint32_t j=0;j<requestOwnerCount;j++) if(requestOwners[j].invocation==record.owner && requestOwners[j].state==OwnerInvalid) {
            record.owner=0;record.relation=4;
        }
        // Invalidations are written into historical records before a slot
        // retires. A retired valid ID needs no live heap address to be read.
    }
    ReleaseSRWLockShared(&eventLock);return SpikeAsyncState()==1 ? count : 0;
}
struct AsyncCompletionWindow { uint64_t invocation,owner,box,sequence; uint32_t epoch,thread; };
static_assert(sizeof(AsyncCompletionWindow)==40,"Opaque completion window ABI");
extern "C" __declspec(dllexport) uint32_t SpikeAsyncCompletionWindow(AsyncCompletionWindow* destination,uint32_t capacity,uint64_t* watermark) {
    if(watermark)*watermark=0;
    if(!destination||capacity!=64||!watermark||SpikeAsyncState()!=1)return 0;
    auto* thread=CurrentThread(false);
    AcquireSRWLockShared(&eventLock);
    *watermark=sequence;uint32_t count=0;
    if(thread)for(uint32_t i=0;i<thread->depth;i++) {
        const auto& frame=thread->frames[i];
        if(frame.target!=asyncCompletionTarget||!frame.asyncOwner||!frame.asyncBox||frame.asyncEpoch!=asyncEpoch)continue;
        bool valid=false;
        for(uint32_t j=0;j<asyncBoxCount;j++)if(asyncBoxes[j].id==frame.asyncBox&&!asyncBoxes[j].invalid&&asyncBoxes[j].owner==frame.asyncOwner)valid=true;
        if(valid)destination[count++]={frame.invocation,frame.asyncOwner,frame.asyncBox,sequence,asyncEpoch,GetCurrentThreadId()};
    }
    ReleaseSRWLockShared(&eventLock);
    if(SpikeAsyncState()!=1){*watermark=0;return 0;}return count;
}
// V1's 40-byte ABI remains unchanged. V2 also seals the exact outer CLR box
// dispatcher already on this thread's stack. Its later STOP is the finite
// unwind boundary; a future/re-entered dispatcher cannot supply that identity.
struct AsyncCompletionWindowV2 { AsyncCompletionWindow window; uint64_t unwind; };
static_assert(sizeof(AsyncCompletionWindowV2)==48,"Opaque bounded completion window ABI");
extern "C" __declspec(dllexport) uint32_t SpikeAsyncCompletionWindowV2(AsyncCompletionWindowV2* destination,uint32_t capacity,uint64_t* watermark) {
    if(watermark)*watermark=0;
    if(!destination||capacity!=64||!watermark||SpikeAsyncState()!=1)return 0;
    auto* thread=CurrentThread(false);
    AcquireSRWLockShared(&eventLock);
    *watermark=sequence;uint32_t count=0;
    if(thread)for(uint32_t i=0;i<thread->depth;i++) {
        const auto& frame=thread->frames[i];
        if(frame.target!=asyncCompletionTarget||!frame.asyncOwner||!frame.asyncBox||frame.asyncEpoch!=asyncEpoch)continue;
        bool valid=false;
        for(uint32_t j=0;j<asyncBoxCount;j++)if(asyncBoxes[j].id==frame.asyncBox&&!asyncBoxes[j].invalid&&asyncBoxes[j].owner==frame.asyncOwner)valid=true;
        if(!valid)continue;
        uint64_t boundary=0;
        for(uint32_t j=0;j<i;j++) {
            const auto& parent=thread->frames[j];
            if(AsyncIsBoxTarget(parent.target)&&parent.asyncOwner==frame.asyncOwner&&parent.asyncBox==frame.asyncBox&&parent.asyncEpoch==frame.asyncEpoch) {
                boundary=parent.invocation;break;
            }
        }
        destination[count++]={{frame.invocation,frame.asyncOwner,frame.asyncBox,sequence,asyncEpoch,GetCurrentThreadId()},boundary};
    }
    ReleaseSRWLockShared(&eventLock);
    if(SpikeAsyncState()!=1){*watermark=0;return 0;}return count;
}
