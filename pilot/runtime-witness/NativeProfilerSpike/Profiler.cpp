// Offline feasibility producer, NOT S2_GC_CONTROLLER authority. Windows x64 only.
// No IL rewrite, attach, customer build, managed callbacks, bodies, or file output.
// The deliberately small COM ABI adapter must be independently audited/pinned
// before shipping. CLR hook observations do not certify request/source ownership.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <unknwn.h>
#include <cor.h> // Installed MinGW metadata interface; no fetched dependency.
#include <rpc.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

using FunctionID = UINT_PTR;
using ModuleID = UINT_PTR;
static_assert(sizeof(void*) == 8, "Windows x64 profile only");
static const GUID ProfilerClass = {0x27dc5775,0x369d,0x4aaf,{0x9a,0x82,0x3f,0xc3,0xd7,0x5d,0x88,0x32}};
static const GUID Callback1 = {0x176fbed1,0xa55c,0x4796,{0x98,0xca,0xa9,0xda,0x0e,0xf8,0x83,0xe7}};
static const GUID Callback2 = {0x8a8cc829,0xccf2,0x49fe,{0xbb,0xae,0x0f,0x02,0x22,0x28,0x07,0x1a}};
static const GUID Info1 = {0x28b5557d,0x3f3f,0x48b4,{0x90,0xb2,0x5f,0x9e,0xea,0x2f,0x6c,0x48}};
static const GUID MetadataImport = {0x7dac8207,0xd3ae,0x4c75,{0x9b,0x67,0x92,0x80,0x1a,0x49,0x7d,0x44}};

// ICorProfilerInfo's inherited, immutable v1 ABI. Calls have exact typed signatures.
// Only GetFunctionInfo(15), SetEventMask(16), SetEnterLeaveFunctionHooks(17),
// SetFunctionIDMapper(18), GetModuleMetaData(21) are used. There is no version fallback.
template<class F> static F InfoSlot(unsigned index);
static IUnknown* info;
template<class F> static F InfoSlot(unsigned index) {
    return reinterpret_cast<F>((*reinterpret_cast<void***>(info))[index]);
}

enum { Dormant=0, Recording=1, Faulted=2, Closed=3 };
enum { None=0, Config=1, Abi=2, Contention=3, Capacity=4, Stack=5, Tail=6, Unload=7 };
enum { Start=1, Stop=2 };
enum { Normal=0, Exception=1 };
struct Event {
    uint64_t sequence, invocation, parent;
    uint32_t target, thread, phase, outcome;
};
static_assert(sizeof(Event) == 40, "Wire layout is fixed and contains IDs/enums only");
struct Target { GUID mvid; mdMethodDef token; };
struct Mapping { FunctionID function; uint32_t target; };
struct Frame { uint64_t invocation, parent; uint32_t target, owner; uint64_t asyncOwner, asyncBox; uint32_t asyncEpoch; };
struct ThreadState {
    uint32_t depth, exceptions, unwinds;
    Frame frames[64];
    FunctionID catchers[16];
    uint32_t unwindTargets[64];
};
static ThreadState threadStates[64];
static uint32_t threadCount;
static DWORD threadSlot=TLS_OUT_OF_INDEXES;
static SRWLOCK threadLock=SRWLOCK_INIT;
static Target targets[64];
static Mapping mappings[256];
static uint32_t targetCount, mappingCount;
static Event events[8192]; // Retained until process exit; no eviction/replay revival.
static uint32_t eventCount;
static uint64_t sequence, invocation;
static volatile LONG state, fault, active;
static bool asyncEnabled;
static bool callsiteOnly;
static bool callsiteExact;
static volatile LONG unwinding;
// Structural fault sites only; no stack, method names or exception data leave
// the native process. The sticky site distinguishes protocol ambiguity causes.
static volatile LONG faultSite;
static SRWLOCK eventLock = SRWLOCK_INIT, mappingLock = SRWLOCK_INIT;
static void Fail(LONG code, LONG site=0) {
    if(InterlockedCompareExchange(&fault, code, None)==None)
        InterlockedExchange(&faultSite,site);
    InterlockedExchange(&state, Faulted);
}
static bool RecordingNow() { return InterlockedCompareExchange(&state, 0, 0) == Recording; }
static ThreadState* CurrentThread(bool create) {
    if (threadSlot==TLS_OUT_OF_INDEXES) { Fail(Abi); return nullptr; }
    auto* current=static_cast<ThreadState*>(TlsGetValue(threadSlot));
    if (current || !create) return current;
    if(asyncEnabled || callsiteExact) AcquireSRWLockExclusive(&threadLock);
    else if (!TryAcquireSRWLockExclusive(&threadLock)) { Fail(Contention); return nullptr; }
    if (threadCount==64) Fail(Capacity);
    else {
        current=&threadStates[threadCount++];
        if(!TlsSetValue(threadSlot,current)) { Fail(Abi); current=nullptr; }
    }
    ReleaseSRWLockExclusive(&threadLock); return current;
}
static uint32_t Selected(FunctionID function) {
    if(asyncEnabled || callsiteExact) AcquireSRWLockShared(&mappingLock);
    else if (!TryAcquireSRWLockShared(&mappingLock)) { Fail(Contention); return 0; }
    uint32_t result=0;
    for (uint32_t i=0;i<mappingCount;i++) if (mappings[i].function==function) { result=mappings[i].target; break; }
    ReleaseSRWLockShared(&mappingLock); return result;
}
#include "RequestOwner.h"
#include "AsyncLineage.h"
static void CaptureAsyncDispatch(uint32_t target);
static bool Append(Frame& frame, uint32_t phase, uint32_t outcome) {
    // ELT2 adds a second identity reader. Its critical sections contain only
    // bounded native memory operations, no CLR calls or application callbacks.
    if(asyncEnabled || callsiteExact) AcquireSRWLockExclusive(&eventLock);
    else if (!TryAcquireSRWLockExclusive(&eventLock)) { Fail(Contention); return false; }
    bool ok=RecordingNow() && eventCount < 8192;
    if (ok) {
        if (phase==Start) frame.invocation=++invocation;
        events[eventCount]={++sequence, frame.invocation, frame.parent, frame.target, GetCurrentThreadId(), phase, outcome};
        RequestOwnerAppend(frame,phase,outcome,eventCount++);
        AsyncLineageAppend(frame,phase,outcome,eventCount-1);
    } else if (RecordingNow()) Fail(Capacity);
    ReleaseSRWLockExclusive(&eventLock); return ok;
}
static void Enter(UINT_PTR target,UINT_PTR receiver=0) {
    if (!RecordingNow()) return;
    auto* thread=CurrentThread(true);
    if (!thread) return;
    if (target<1 || target>targetCount || thread->depth==64) { Fail(Stack,1); return; }
    Frame frame={0, thread->depth ? thread->frames[thread->depth-1].invocation : 0, static_cast<uint32_t>(target),
        thread->depth ? thread->frames[thread->depth-1].owner : 0,
        thread->depth ? thread->frames[thread->depth-1].asyncOwner : 0,
        thread->depth ? thread->frames[thread->depth-1].asyncBox : 0,
        thread->depth ? thread->frames[thread->depth-1].asyncEpoch : 0};
    AsyncLineageReceiver(frame,receiver);
    if (Append(frame,Start,Normal)) {
        thread->frames[thread->depth++]=frame; InterlockedIncrement(&active);
    }
}
static void End(uint32_t target, uint32_t outcome) {
    if (!RecordingNow()) return;
    auto* thread=CurrentThread(false);
    if (!thread || !thread->depth || thread->frames[thread->depth-1].target!=target) { Fail(Stack,2); return; }
    Frame frame=thread->frames[--thread->depth]; InterlockedDecrement(&active);
    Append(frame,Stop,outcome);
}
extern "C" void NativeEnter(UINT_PTR target) {
    DWORD saved=GetLastError(); Enter(target); SetLastError(saved);
}
extern "C" void NativeLeave(UINT_PTR target) {
    DWORD saved=GetLastError(); End(static_cast<uint32_t>(target),Normal); SetLastError(saved);
}
extern "C" void NativeTail(UINT_PTR) {
    DWORD saved=GetLastError(); Fail(Tail); SetLastError(saved);
}
// ELT2 supplies a CLR-owned ephemeral argument/return range, never an app label.
extern "C" void NativeEnter2(FunctionID,UINT_PTR target,UINT_PTR,AsyncArguments* arguments) {
    DWORD saved=GetLastError();
    UINT_PTR receiver=0;
    if(AsyncIsBoxTarget(static_cast<uint32_t>(target))||target==asyncCompletionTarget) {
        if(!arguments || !arguments->count || arguments->ranges[0].length<sizeof(receiver)) AsyncFail(Abi);
        else memcpy(&receiver,reinterpret_cast<void*>(arguments->ranges[0].address),sizeof(receiver));
    }
    Enter(target,receiver);
    if(AsyncIsBoxTarget(static_cast<uint32_t>(target))) CaptureAsyncDispatch(static_cast<uint32_t>(target));
    SetLastError(saved);
}
extern "C" void NativeLeave2(FunctionID,UINT_PTR target,UINT_PTR,AsyncArgumentRange* result) {
    DWORD saved=GetLastError();
    if(target==asyncBuilderTarget) {
        UINT_PTR box=0;
        if(!result || result->length!=sizeof(box) || !result->address) AsyncFail(Abi);
        else memcpy(&box,reinterpret_cast<void*>(result->address),sizeof(box));
        AsyncLineageBuilderReturn(box);
    }
    if(target<=64&&asyncKickoffTargets[target]) {
        UINT_PTR task=0;
        if(!result||result->length!=sizeof(task)||!result->address)AsyncFail(Abi);
        else memcpy(&task,reinterpret_cast<void*>(result->address),sizeof(task));
        AsyncLineageKickoffReturn(static_cast<uint32_t>(target),task);
    }
    uint32_t outcome=Normal;
    if(target==asyncCompletionTarget) {
        // Task<T>.TrySetResult returns true exactly when this Task completes.
        // A failed attempt cannot be confused with completion of that instance.
        unsigned char success=0;
        if(!result||(result->length!=1&&result->length!=4)||!result->address)AsyncFail(Abi);
        else memcpy(&success,reinterpret_cast<void*>(result->address),sizeof(success));
        if(success>1)AsyncFail(Abi);
        outcome=success==1?Normal:Exception;
    }
    End(static_cast<uint32_t>(target),outcome); SetLastError(saved);
}
extern "C" void NativeTail2(FunctionID,UINT_PTR,UINT_PTR) { NativeTail(0); }
extern "C" void EnterHook(FunctionID);
extern "C" void LeaveHook(FunctionID);
extern "C" void TailHook(FunctionID);
extern "C" void EnterHook2(FunctionID,UINT_PTR,UINT_PTR,AsyncArguments*);
extern "C" void LeaveHook2(FunctionID,UINT_PTR,UINT_PTR,AsyncArgumentRange*);
extern "C" void TailHook2(FunctionID,UINT_PTR,UINT_PTR);

static UINT_PTR STDMETHODCALLTYPE Mapper(FunctionID function, BOOL* hook) {
    *hook=FALSE;
    if (callsiteOnly) return 0;
    if (!RecordingNow()) return 0;
    UINT_PTR klass=0; ModuleID module=0; mdToken token=0;
    using GetFunctionInfo=HRESULT (STDMETHODCALLTYPE*)(void*,FunctionID,UINT_PTR*,ModuleID*,mdToken*);
    if (FAILED(InfoSlot<GetFunctionInfo>(15)(info,function,&klass,&module,&token))) { Fail(Abi); return 0; }
    bool possible=false;
    for (uint32_t i=0;i<targetCount;i++) if (targets[i].token==token) possible=true;
    if (!possible) return 0;
    IMetaDataImport* metadata=nullptr;
    using GetModuleMetadata=HRESULT (STDMETHODCALLTYPE*)(void*,ModuleID,DWORD,REFIID,IUnknown**);
    if (FAILED(InfoSlot<GetModuleMetadata>(21)(info,module,0,MetadataImport,reinterpret_cast<IUnknown**>(&metadata))) || !metadata) {
        Fail(Abi); return 0;
    }
    GUID mvid={}; ULONG length=0;
    HRESULT result=metadata->GetScopeProps(nullptr,0,&length,&mvid); metadata->Release();
    if (FAILED(result)) { Fail(Abi); return 0; }
    uint32_t selected=0;
    for (uint32_t i=0;i<targetCount;i++) if (targets[i].token==token && IsEqualGUID(targets[i].mvid,mvid)) selected=i+1;
    if (!selected) return 0;
    if(asyncEnabled || callsiteExact) AcquireSRWLockExclusive(&mappingLock);
    else if (!TryAcquireSRWLockExclusive(&mappingLock)) { Fail(Contention); return 0; }
    bool found=false;
    for (uint32_t i=0;i<mappingCount;i++) if (mappings[i].function==function) {
        found=true; if(mappings[i].target!=selected) Fail(Abi);
    }
    if (!found) {
        if (mappingCount==256) Fail(Capacity);
        else mappings[mappingCount++]={function,selected};
    }
    ReleaseSRWLockExclusive(&mappingLock);
    if (!RecordingNow()) return 0;
    *hook=TRUE; return selected;
}
#include "Callsite.h"

static bool LoadTargets() {
    char input[4096]={}; DWORD length=GetEnvironmentVariableA("TRACE_RW_SPIKE_TARGETS",input,sizeof(input));
    if (!length || length>=sizeof(input)) return false;
    char* cursor=input;
    while (*cursor) {
        if (targetCount==64 || strlen(cursor)<45 || cursor[36]!=':') return false;
        for (int i=0;i<36;i++) {
            bool dash=i==8||i==13||i==18||i==23;
            char c=cursor[i];
            if (dash ? c!='-' : !((c>='0'&&c<='9')||(c>='a'&&c<='f')||(c>='A'&&c<='F'))) return false;
        }
        cursor[36]=0; GUID mvid={};
        if (UuidFromStringA(reinterpret_cast<RPC_CSTR>(cursor),&mvid)!=RPC_S_OK || IsEqualGUID(mvid,GUID_NULL)) return false;
        char* tokenStart=cursor+37;
        for (int i=0;i<8;i++) { char c=tokenStart[i]; if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')||(c>='A'&&c<='F'))) return false; }
        if (tokenStart[8]!=',' && tokenStart[8]!=0) return false;
        char end=tokenStart[8]; tokenStart[8]=0;
        mdMethodDef token=static_cast<mdMethodDef>(strtoul(tokenStart,nullptr,16));
        if ((token&0xff000000)!=0x06000000 || !(token&0x00ffffff)) return false;
        for(uint32_t i=0;i<targetCount;i++) if (targets[i].token==token&&IsEqualGUID(targets[i].mvid,mvid)) return false;
        targets[targetCount++]={mvid,token};
        cursor=tokenStart+8; if(end) { cursor++; if(!*cursor) return false; }
    }
    SecureZeroMemory(input,sizeof(input)); return targetCount>0;
}

// ICorProfilerCallback2: immutable x64 COM layout (IUnknown + 69 v1 + 8 v2 slots).
// Unsubscribed notifications have a no-op HRESULT callback. On x64 extra incoming
// arguments are ignored by that stub; this is intentionally not an x86 adapter.
struct ComObject { void** vtable; volatile LONG refs; };
static void* callbacks[80];
static ComObject profiler={callbacks,1};
static HRESULT STDMETHODCALLTYPE Query(void* self, REFIID iid, void** out) {
    if (!out) return E_POINTER;
    *out=nullptr;
    if (!IsEqualGUID(iid,IID_IUnknown)&&!IsEqualGUID(iid,Callback1)&&!IsEqualGUID(iid,Callback2)) return E_NOINTERFACE;
    *out=self; InterlockedIncrement(&static_cast<ComObject*>(self)->refs); return S_OK;
}
static ULONG STDMETHODCALLTYPE Add(void* self) { return InterlockedIncrement(&static_cast<ComObject*>(self)->refs); }
static ULONG STDMETHODCALLTYPE Release(void* self) { return InterlockedDecrement(&static_cast<ComObject*>(self)->refs); }
static HRESULT STDMETHODCALLTYPE Noop(void*) { return S_OK; }
static HRESULT STDMETHODCALLTYPE Initialize(void*, IUnknown* runtime) {
    if (state!=Dormant || !LoadTargets() || !LoadRequestOwner() || !InitializeAsyncLineage(runtime)) { Fail(Config); return E_FAIL; }
    threadSlot=TlsAlloc();
    if (threadSlot==TLS_OUT_OF_INDEXES) { Fail(Abi); return E_FAIL; }
    if (FAILED(runtime->QueryInterface(Info1,reinterpret_cast<void**>(&info))) || !InitializeCallsite(runtime)) { Fail(Abi); return E_FAIL; }
    // Combined observation is a separate experimental profile, never a
    // request/dispatch certificate. Preserve the default mixed-mode rejection.
    char combined[4]={};
    DWORD combinedLength=GetEnvironmentVariableA("TRACE_RW_SPIKE_ASYNC_CALLSITE",combined,sizeof(combined));
    bool combinedEnabled=combinedLength==1 && combined[0]=='1';
    if((combinedLength && (!combinedEnabled || !asyncEnabled || !callsiteEnabled || !callsiteExact || callsiteOnly)) ||
       (asyncEnabled && callsiteEnabled && !combinedEnabled)) {Fail(Config);return E_FAIL;}
    if(callsiteOnly && requestOwnerTarget) {Fail(Config);return E_FAIL;}
    // ENTERLEAVE | EXCEPTIONS | FUNCTION_UNLOADS | MODULE_LOADS |
    // DISABLE_INLINING | DISABLE_OPTIMIZATIONS. ReadyToRun must be disabled at launch.
    using SetMask=HRESULT (STDMETHODCALLTYPE*)(void*,DWORD);
    using SetHooks=HRESULT (STDMETHODCALLTYPE*)(void*,void*,void*,void*);
    using SetMapper=HRESULT (STDMETHODCALLTYPE*)(void*,void*);
    HRESULT mask=InfoSlot<SetMask>(16)(info,0x1000|0x40|0x1|0x4|0x200000|0x400000|
        (callsiteEnabled ? 0x10100020 : 0)|(asyncEnabled ? 0x06000080 : 0));
    HRESULT hooks=asyncEnabled ?
        reinterpret_cast<SetHooks>((*reinterpret_cast<void***>(asyncInfo))[37])(asyncInfo,
            reinterpret_cast<void*>(EnterHook2),reinterpret_cast<void*>(LeaveHook2),reinterpret_cast<void*>(TailHook2)) :
        InfoSlot<SetHooks>(17)(info,reinterpret_cast<void*>(EnterHook),reinterpret_cast<void*>(LeaveHook),reinterpret_cast<void*>(TailHook));
    HRESULT mapper=InfoSlot<SetMapper>(18)(info,reinterpret_cast<void*>(Mapper));
    if (FAILED(mask)||FAILED(hooks)||FAILED(mapper)) { Fail(Abi); return E_FAIL; }
    InterlockedExchange(&state,Recording); return S_OK;
}
static HRESULT STDMETHODCALLTYPE Shutdown(void*) {
    if (active!=0) Fail(Stack);
    if (RecordingNow()) InterlockedExchange(&state,Closed);
    // Keep the COM lease alive until DLL teardown. No late callback sees freed info.
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE Unwind(void*,FunctionID function) {
    if (!RecordingNow()) return S_OK;
    auto* thread=CurrentThread(false);
    if (!thread || !thread->exceptions) return S_OK;
    uint32_t target=Selected(function);
    if (thread->catchers[thread->exceptions-1]==function) {
        // CLR visits a catcher on unwind entry without the paired function-exit
        // callback: the frame continues through the catch. Do not reserve an
        // unwind stack slot for that visit, even when the catcher is unselected.
        // FunctionID cannot disambiguate recursive selected catcher occurrences.
        if (target) {
            uint32_t instances=0;
            for(uint32_t i=0;i<thread->depth;i++) if(thread->frames[i].target==target) instances++;
            if(instances!=1) Fail(Stack,4);
        }
        return S_OK;
    }
    if(thread->unwinds==64) { Fail(Stack,3); return S_OK; }
    // A finally body still executes between UnwindFunctionEnter/Leave. STOP is
    // emitted only on Leave; Enter alone is not a closed method lifetime.
    thread->unwindTargets[thread->unwinds++]=target;
    InterlockedIncrement(&unwinding);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE UnwindLeave(void*) {
    if (!RecordingNow()) return S_OK;
    auto* thread=CurrentThread(false);
    if (thread && thread->unwinds) {
        uint32_t target=thread->unwindTargets[--thread->unwinds];
        InterlockedDecrement(&unwinding);
        if(target) End(target,Exception);
    }
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE ExceptionThrown(void*,UINT_PTR) {
    if (!RecordingNow()) return S_OK;
    auto* thread=CurrentThread(false);
    if (thread && thread->depth) {
        if(thread->exceptions==16) Fail(Stack,5);
        else thread->catchers[thread->exceptions++]=0;
    }
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE CatcherFound(void*,FunctionID function) {
    if (!RecordingNow()) return S_OK;
    auto* thread=CurrentThread(false);
    if (thread && thread->exceptions) thread->catchers[thread->exceptions-1]=function;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE CatcherEnter(void*,FunctionID function,UINT_PTR) {
    if (!RecordingNow()) return S_OK;
    auto* thread=CurrentThread(false);
    if (thread && thread->exceptions) {
        if(thread->catchers[thread->exceptions-1]!=function) Fail(Stack,6);
        else thread->exceptions--;
    }
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE FunctionUnload(void*,FunctionID function) {
    if (RecordingNow() && Selected(function)) Fail(Unload);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE ModuleUnload(void*,ModuleID module) {
    CallsiteModuleUnloaded(module);
    if (!RecordingNow()) return S_OK;
    // Conservatively fail this entire spike on an unload: no source/module epoch
    // certification exists here. Product scope isolation is future work.
    (void)module; Fail(Unload); return S_OK;
}
static HRESULT STDMETHODCALLTYPE NoCached(void*,FunctionID,BOOL* use) { *use=FALSE; return S_OK; }
static HRESULT STDMETHODCALLTYPE NoInline(void*,FunctionID,FunctionID,BOOL* use) { *use=FALSE; return S_OK; }
static void* factoryTable[5];
static ComObject factory={factoryTable,1};
static HRESULT STDMETHODCALLTYPE FactoryQuery(void* self,REFIID iid,void** out) {
    if (!out) return E_POINTER;
    *out=nullptr;
    if (!IsEqualGUID(iid,IID_IUnknown)&&!IsEqualGUID(iid,IID_IClassFactory)) return E_NOINTERFACE;
    *out=self; Add(self); return S_OK;
}
static HRESULT STDMETHODCALLTYPE Create(void*,IUnknown* outer,REFIID iid,void** out) {
    if(outer) return CLASS_E_NOAGGREGATION;
    return Query(&profiler,iid,out);
}
static HRESULT STDMETHODCALLTYPE Lock(void*,BOOL) { return S_OK; }
extern "C" __declspec(dllexport) HRESULT STDMETHODCALLTYPE DllGetClassObject(REFCLSID clsid,REFIID iid,void** out) {
    if (!out) return E_POINTER;
    *out=nullptr;
    if(!IsEqualGUID(clsid,ProfilerClass)) return CLASS_E_CLASSNOTAVAILABLE;
    for(auto& entry:callbacks) entry=reinterpret_cast<void*>(Noop);
    callbacks[0]=reinterpret_cast<void*>(Query); callbacks[1]=reinterpret_cast<void*>(Add); callbacks[2]=reinterpret_cast<void*>(Release);
    callbacks[3]=reinterpret_cast<void*>(Initialize); callbacks[4]=reinterpret_cast<void*>(Shutdown);
    callbacks[14]=reinterpret_cast<void*>(CallsiteModuleLoaded);
    callbacks[24]=reinterpret_cast<void*>(CallsiteJitted);
    callbacks[15]=reinterpret_cast<void*>(ModuleUnload); callbacks[22]=reinterpret_cast<void*>(FunctionUnload);
    callbacks[25]=reinterpret_cast<void*>(NoCached); callbacks[28]=reinterpret_cast<void*>(NoInline);
    callbacks[54]=reinterpret_cast<void*>(ExceptionThrown); callbacks[59]=reinterpret_cast<void*>(CatcherFound);
    callbacks[62]=reinterpret_cast<void*>(Unwind);
    callbacks[63]=reinterpret_cast<void*>(UnwindLeave);
    callbacks[66]=reinterpret_cast<void*>(CatcherEnter);
    callbacks[73]=reinterpret_cast<void*>(AsyncGarbageCollectionStarted);
    callbacks[49]=reinterpret_cast<void*>(AsyncMovedReferences);
    callbacks[74]=reinterpret_cast<void*>(AsyncSurvivingReferences);
    callbacks[75]=reinterpret_cast<void*>(AsyncGarbageCollectionFinished);
    factoryTable[0]=reinterpret_cast<void*>(FactoryQuery); factoryTable[1]=reinterpret_cast<void*>(Add);
    factoryTable[2]=reinterpret_cast<void*>(Release); factoryTable[3]=reinterpret_cast<void*>(Create); factoryTable[4]=reinterpret_cast<void*>(Lock);
    return FactoryQuery(&factory,iid,out);
}
extern "C" __declspec(dllexport) uint32_t SpikeState() { return InterlockedCompareExchange(&state,0,0); }
// Read the immutable native launch target, with unique *loaded* module origin.
// A caller's managed method list, or a second PE preserving the MVID, cannot
// relabel a native invocation. No address/ModuleID leaves this boundary.
extern "C" __declspec(dllexport) uint32_t SpikeTargetSubject(uint32_t target,CallsiteFrame* destination) {
    if(!destination || !RecordingNow() || !callsiteEnabled || target<1 || target>targetCount || callsiteModuleFault) return 0;
    if(!CallsiteLockShared(&callsiteModuleLock)) return 0;
    uint32_t matches=0;
    for(uint32_t i=0;i<callsiteModuleCount;i++)
        if(callsiteModules[i].module && IsEqualGUID(callsiteModules[i].mvid,targets[target-1].mvid)) matches++;
    CallsiteFrame result={targets[target-1].mvid,targets[target-1].token,0,1,0};
    ReleaseSRWLockShared(&callsiteModuleLock);
    if(matches!=1 || !RecordingNow() || callsiteModuleFault) return 0;
    *destination=result; return 1;
}
extern "C" __declspec(dllexport) uint32_t SpikeFault() { return InterlockedCompareExchange(&fault,0,0); }
extern "C" __declspec(dllexport) uint32_t SpikeFaultSite() { return InterlockedCompareExchange(&faultSite,0,0); }
extern "C" __declspec(dllexport) uint32_t SpikePendingUnwind() { return InterlockedCompareExchange(&unwinding,0,0); }
extern "C" __declspec(dllexport) uint32_t SpikeRead(Event* destination,uint32_t capacity) {
    if (!destination || capacity>8192 || !RecordingNow()) return 0;
    if(asyncEnabled || callsiteExact) AcquireSRWLockShared(&eventLock);
    else if (!TryAcquireSRWLockShared(&eventLock)) { Fail(Contention); return 0; }
    uint32_t count=eventCount;
    if (capacity<count) { ReleaseSRWLockShared(&eventLock); return 0; }
    memcpy(destination,events,count*sizeof(Event)); ReleaseSRWLockShared(&eventLock);
    return RecordingNow() ? count : 0;
}
