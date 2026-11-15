// Compile the actual native implementation in a separate owned fixture image.
// No CLR injection, proof receipt or test-only export enters the product DLL.
#include <cstdio>
#include "../../../pilot/runtime-witness/NativeProfilerSpike/Profiler.cpp"
static uint32_t TestAsyncRegistry();
static uint32_t TestTargetCapacity();
static HANDLE readyEvent, doneEvent;
static uint32_t operation, observed;
static DWORD WINAPI Worker(void*) {
    SetEvent(readyEvent);
    switch(operation) {
        case 0: CallsiteModuleUnloaded(1); observed=callsiteModules[0].module==0; break;
        case 1: { CallsiteFrame subject={}; observed=SpikeTargetSubject(1,&subject); break; }
        case 2: observed=SpikeCallsiteCodeCount(); break;
        case 3: { Event result[1]={}; observed=SpikeRead(result,1); break; }
        case 4: { RequestOwnerRecord result[1]={}; observed=SpikeOwnerRead(result,1); break; }
        case 5: { AsyncRecord result[1]={}; observed=SpikeAsyncRead(result,1); break; }
    }
    SetEvent(doneEvent); return 0;
}
extern "C" __declspec(dllexport) uint32_t TestNativeLocks() {
    uint32_t failures=0;
    readyEvent=CreateEventW(nullptr,TRUE,FALSE,nullptr); doneEvent=CreateEventW(nullptr,TRUE,FALSE,nullptr);
    if(!readyEvent||!doneEvent)return 0xffffffffU;
    for(uint32_t exact=0;exact<=1;exact++)for(operation=0;operation<6;operation++) {
        callsiteEnabled=true;callsiteExact=exact!=0;state=Recording;fault=0;callsiteModuleFault=0;
        callsiteModuleCount=1;callsiteModules[0]={1,ProfilerClass};targetCount=1;targets[0]={ProfilerClass,0x06000001};
        callsiteCodeCount=1;eventCount=1;events[0]={1,1,0,1,1,Start,Normal};requestOwnerTarget=1;
        requestOwnerFault=0;requestOwnerCount=1;requestOwners[0]={1,OwnerOpen,Normal};requestOwnerIndices[0]=1;
        asyncEnabled=operation==5;asyncFault=0;asyncGcActive=0;asyncEpoch=1;
        asyncRecords[0]={events[0],1,1,1,1};
        observed=99;ResetEvent(readyEvent);ResetEvent(doneEvent);
        SRWLOCK* held=operation<2?&callsiteModuleLock:operation==2?&callsiteCodeLock:&eventLock;
        AcquireSRWLockExclusive(held);
        HANDLE thread=CreateThread(nullptr,0,Worker,nullptr,0,nullptr);
        bool ready=thread&&WaitForSingleObject(readyEvent,5000)==WAIT_OBJECT_0;
        DWORD before=ready?WaitForSingleObject(doneEvent,100):WAIT_FAILED;
        // Exact mode must wait for the bounded native memory critical section.
        // Legacy TryAcquire behavior deliberately remains unchanged.
        if(!ready || ((exact||operation==5)?before!=WAIT_TIMEOUT:before!=WAIT_OBJECT_0))failures++;
        ReleaseSRWLockExclusive(held);
        if(!thread||WaitForSingleObject(thread,5000)!=WAIT_OBJECT_0)failures++;
        if(thread)CloseHandle(thread);
        if(exact||operation==5) {if(observed!=1||state!=Recording||fault||callsiteModuleFault)failures++;}
        else if(operation==0) {if(callsiteModuleFault!=3)failures++;}
        else if(operation==3) {if(state!=Faulted||fault!=Contention||observed!=0)failures++;}
        else if(observed!=0)failures++;
    }
    CloseHandle(readyEvent);CloseHandle(doneEvent);return failures+TestAsyncRegistry()+TestTargetCapacity();
}

static uint32_t TestTargetCapacity() {
    uint32_t failures=0;char plan[4096]={},entry[64]={};
    for(uint32_t i=1;i<=64;i++) {
        sprintf(entry,"%s27dc5775-369d-4aaf-9a82-3fc3d75d8832:%08x",i==1?"":",",0x06000000+i);
        strcat(plan,entry);
    }
    SetEnvironmentVariableA("TRACE_RW_SPIKE_TARGETS",plan);targetCount=0;
    if(!LoadTargets()||targetCount!=64||targets[63].token!=0x06000040)failures++;
    strcat(plan,",27dc5775-369d-4aaf-9a82-3fc3d75d8832:06000041");
    SetEnvironmentVariableA("TRACE_RW_SPIKE_TARGETS",plan);targetCount=0;
    if(LoadTargets())failures++;
    SetEnvironmentVariableA("TRACE_RW_SPIKE_TARGETS","27dc5775-369d-4aaf-9a82-3fc3d75d8832:06000040,27dc5775-369d-4aaf-9a82-3fc3d75d8832:06000040");targetCount=0;
    if(LoadTargets())failures++;
    SetEnvironmentVariableA("TRACE_RW_SPIKE_TARGETS",nullptr);targetCount=0;
    return failures;
}

// Controlled malformed range/retirement/capacity tests of the actual code.
// Fake addresses stay inside this separate fixture; no CLR/object claim exists.
static uint32_t TestAsyncRegistry() {
    uint32_t failures=0;
    auto reset=[]() {
        asyncEnabled=true;asyncFullGc=true;asyncFault=0;asyncGcActive=1;asyncEpoch=1;
        asyncBoxCount=2;asyncBoxIdentity=2;eventCount=2;asyncGcCount=asyncGcMoves=asyncGcRetired=0;
        SecureZeroMemory(asyncBoxes,sizeof(asyncBoxes));SecureZeroMemory(asyncRecords,sizeof(asyncRecords));
        asyncBoxes[0]={100,1,111,false,0,0,true,false};asyncBoxes[1]={1000,2,222,false,0,0,false,false};
        asyncRecords[0].box=1;asyncRecords[0].owner=111;asyncRecords[0].relation=1;
        asyncRecords[1].box=2;asyncRecords[1].owner=222;asyncRecords[1].relation=1;
    };
    UINT_PTR old=90,next=190;ULONG length=20;
    // Collected Gen0 moves; independently classified uncollected Gen1 keeps
    // its address without requiring a callback for that generation.
    reset();AsyncGcRanges(1,&old,&next,&length);AsyncGarbageCollectionFinished(nullptr);
    if(asyncBoxes[0].address!=200||asyncBoxes[1].address!=1000||asyncFault||asyncGcMoves!=1)failures++;
    // Missing collected range is a tombstone for that box only.
    reset();AsyncGarbageCollectionFinished(nullptr);
    if(!asyncBoxes[0].invalid||asyncRecords[0].owner||asyncRecords[0].relation!=4||asyncRecords[1].owner!=222||asyncFault)failures++;
    // Duplicate mapping may never choose a convenient occurrence.
    reset();AsyncGcRanges(1,&old,&next,&length);AsyncGcRanges(1,&old,&next,&length);AsyncGarbageCollectionFinished(nullptr);
    if(!asyncBoxes[0].invalid||asyncRecords[1].owner!=222||asyncFault)failures++;
    // Malformed range header cannot erase an uncollected sibling's proof.
    reset();AsyncGcRanges(1,nullptr,nullptr,nullptr);AsyncGarbageCollectionFinished(nullptr);
    if(!asyncBoxes[0].invalid||asyncRecords[1].owner!=222||asyncFault)failures++;
    // Collision in final addresses invalidates both colliding identities.
    reset();next=990;AsyncGcRanges(1,&old,&next,&length);AsyncGarbageCollectionFinished(nullptr);
    if(!asyncBoxes[0].invalid||!asyncBoxes[1].invalid||asyncRecords[0].owner||asyncRecords[1].owner||asyncFault)failures++;
    reset();asyncGcActive=0;asyncBuilderTarget=1;
    threadSlot=TlsAlloc();if(threadSlot==TLS_OUT_OF_INDEXES)return failures+2;
    ThreadState thread={};thread.depth=1;thread.frames[0]={0,0,1,0,111,0,1};TlsSetValue(threadSlot,&thread);
    asyncBoxCount=1024;asyncBoxIdentity=1024;
    for(uint32_t i=0;i<1024;i++)asyncBoxes[i]={10000+i,i+1,111,false,0,0,false,false};
    AsyncLineageBuilderReturn(900000);
    if(asyncFault||thread.frames[0].asyncOwner||thread.frames[0].asyncBox||asyncRecords[0].owner!=111)failures++;
    // Completing one existing Task permits reuse of the slot, not of its ID.
    asyncBoxes[0].completed=true;thread.frames[0].asyncOwner=111;
    AsyncLineageBuilderReturn(900000);
    if(asyncFault||thread.frames[0].asyncBox!=1025||asyncBoxes[0].id!=1025||asyncRecords[0].owner!=111)failures++;
    // Window comes only from this thread's actual native completion frames.
    asyncCompletionTarget=2;sequence=77;thread.frames[0]={55,0,2,0,111,1025,1};
    AsyncCompletionWindow windows[64]={};uint64_t watermark=0;
    auto capture=[&](){return SpikeAsyncCompletionWindow(windows,64,&watermark);};
    if(capture()!=1||windows[0].invocation!=55||windows[0].owner!=111||windows[0].box!=1025||windows[0].thread!=GetCurrentThreadId()||watermark!=77)failures++;
    thread.frames[0].target=1;if(capture()!=0||watermark!=77)failures++;
    thread.frames[0].target=2;thread.frames[0].asyncOwner=222;if(capture()!=0)failures++;
    thread.frames[0].asyncOwner=111;thread.frames[0].asyncEpoch=2;if(capture()!=0)failures++;
    thread.frames[0].asyncEpoch=1;asyncBoxes[0].invalid=true;if(capture()!=0)failures++;
    if(SpikeAsyncCompletionWindow(windows,63,&watermark)!=0||watermark)failures++;
    // Fresh parser root masks an inherited invalid box without restoring it.
    requestOwnerTarget=1;eventCount=3;events[2]={78,999,55,1,GetCurrentThreadId(),Start,Normal};
    asyncRecords[0].owner=0;asyncRecords[0].relation=4;
    Frame root={999,55,1,0,111,1025,1};AsyncLineageAppend(root,Start,Normal,2);
    if(root.asyncOwner!=999||root.asyncBox||asyncRecords[2].owner!=999||asyncRecords[2].box||asyncRecords[2].relation!=1||
        !asyncBoxes[0].invalid||asyncRecords[0].owner||asyncRecords[0].relation!=4)failures++;
    TlsSetValue(threadSlot,nullptr);TlsFree(threadSlot);threadSlot=TLS_OUT_OF_INDEXES;
    return failures;
}
