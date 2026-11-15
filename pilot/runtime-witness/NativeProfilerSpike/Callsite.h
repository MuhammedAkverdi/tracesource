// Opt-in, synchronous current-thread CLR stack feasibility probe. Native IPs
// exist only during this call and never cross the DLL boundary. Not GE authority.
static const GUID Info2 = {0xcc0935cd,0xa518,0x487d,{0xb0,0xbb,0xa9,0x32,0x14,0xe6,0x54,0x78}};
static IUnknown* callsiteInfo;
static bool callsiteEnabled;
struct CallsiteModule { ModuleID module; GUID mvid; };
static CallsiteModule callsiteModules[1024];
static uint32_t callsiteModuleCount;
static SRWLOCK callsiteModuleLock=SRWLOCK_INIT;
static volatile LONG callsiteModuleFault;
// Exact callsite readers and CLR callbacks share only bounded native memory.
// Metadata/stack/JIT APIs run outside these locks; waiting cannot call back into
// the CLR. Preserve the old TryAcquire profile when exact mode is disabled.
static bool CallsiteLockShared(SRWLOCK* lock) {
    if(callsiteExact) {AcquireSRWLockShared(lock);return true;}
    return TryAcquireSRWLockShared(lock)!=0;
}
static bool CallsiteLockExclusive(SRWLOCK* lock) {
    if(callsiteExact) {AcquireSRWLockExclusive(lock);return true;}
    return TryAcquireSRWLockExclusive(lock)!=0;
}
static HRESULT STDMETHODCALLTYPE CallsiteModuleLoaded(void*,ModuleID module,HRESULT status) {
    if(!callsiteEnabled || FAILED(status)) return S_OK;
    using Metadata=HRESULT (STDMETHODCALLTYPE*)(void*,ModuleID,DWORD,REFIID,IUnknown**);
    IMetaDataImport* metadata=nullptr;
    if(FAILED(InfoSlot<Metadata>(21)(info,module,0,MetadataImport,reinterpret_cast<IUnknown**>(&metadata))) || !metadata) {
        InterlockedExchange(&callsiteModuleFault,1); return S_OK;
    }
    GUID mvid={}; ULONG length=0;
    HRESULT result=metadata->GetScopeProps(nullptr,0,&length,&mvid); metadata->Release();
    if(FAILED(result) || IsEqualGUID(mvid,GUID_NULL)) { InterlockedExchange(&callsiteModuleFault,2); return S_OK; }
    if(!CallsiteLockExclusive(&callsiteModuleLock)) { InterlockedExchange(&callsiteModuleFault,3); return S_OK; }
    if(callsiteModuleCount==1024) InterlockedExchange(&callsiteModuleFault,4);
    else callsiteModules[callsiteModuleCount++]={module,mvid};
    ReleaseSRWLockExclusive(&callsiteModuleLock); return S_OK;
}
static void CallsiteModuleUnloaded(ModuleID module) {
    if(!callsiteEnabled) return;
    if(!CallsiteLockExclusive(&callsiteModuleLock)) { InterlockedExchange(&callsiteModuleFault,3); return; }
    for(uint32_t i=0;i<callsiteModuleCount;i++) if(callsiteModules[i].module==module) callsiteModules[i].module=0;
    ReleaseSRWLockExclusive(&callsiteModuleLock);
}
struct CallsiteFrame { GUID mvid; uint32_t token, ilOffset, flags, reserved; };
static_assert(sizeof(CallsiteFrame)==32, "Identity-only callsite ABI");
struct NativeIlMap { uint32_t ilOffset, start, end; };
struct CallsiteCode { FunctionID function; UINT_PTR start; ULONG size, count; NativeIlMap maps[256]; };
static CallsiteCode callsiteCode[512];
static uint32_t callsiteCodeCount;
static SRWLOCK callsiteCodeLock=SRWLOCK_INIT;
static HRESULT STDMETHODCALLTYPE CallsiteJitted(void*,FunctionID function,HRESULT status,BOOL) {
    if(!callsiteEnabled || FAILED(status)) return S_OK;
    using FunctionInfo=HRESULT (STDMETHODCALLTYPE*)(void*,FunctionID,UINT_PTR*,ModuleID*,mdToken*);
    UINT_PTR klass=0; ModuleID module=0; mdToken token=0;
    if(FAILED(InfoSlot<FunctionInfo>(15)(info,function,&klass,&module,&token))) return S_OK;
    GUID mvid={};
    if(!CallsiteLockShared(&callsiteModuleLock)) return S_OK;
    for(uint32_t i=0;i<callsiteModuleCount;i++) if(callsiteModules[i].module==module) mvid=callsiteModules[i].mvid;
    ReleaseSRWLockShared(&callsiteModuleLock);
    // Cache only the host-selected fixture modules. Framework names, paths and
    // arbitrary application labels do not opt a module into this profile.
    bool selected=false;
    for(uint32_t i=0;i<targetCount;i++) if(IsEqualGUID(targets[i].mvid,mvid) &&
        (!callsiteExact || targets[i].token==token)) selected=true;
    if(!selected) return S_OK;
    using CodeInfo=HRESULT (STDMETHODCALLTYPE*)(void*,FunctionID,UINT_PTR*,ULONG*);
    using IlMap=HRESULT (STDMETHODCALLTYPE*)(void*,FunctionID,ULONG,ULONG*,NativeIlMap*);
    CallsiteCode code={}; code.function=function;
    if(FAILED(InfoSlot<CodeInfo>(5)(info,function,&code.start,&code.size)) ||
       FAILED(InfoSlot<IlMap>(35)(info,function,256,&code.count,code.maps)) || code.count>256) {
        code.size=0; code.count=0;
    }
    if(!CallsiteLockExclusive(&callsiteCodeLock)) return S_OK;
    if(callsiteCodeCount==512) InterlockedExchange(&callsiteModuleFault,5);
    else callsiteCode[callsiteCodeCount++]=code;
    ReleaseSRWLockExclusive(&callsiteCodeLock); SecureZeroMemory(&code,sizeof(code)); return S_OK;
}
struct NativeCallsiteFrame { FunctionID function; UINT_PTR ip; };
struct CallsiteCapture { NativeCallsiteFrame frames[64]; uint32_t count, failure, requested; bool complete; };
static bool InitializeCallsite(IUnknown* runtime) {
    char exact[4]={}; DWORD exactLength=GetEnvironmentVariableA("TRACE_RW_SPIKE_CALLSITE_EXACT",exact,sizeof(exact));
    if(exactLength && (exactLength!=1 || exact[0]!='1')) return false;
    char only[4]={}; DWORD onlyLength=GetEnvironmentVariableA("TRACE_RW_SPIKE_CALLSITE_ONLY",only,sizeof(only));
    if(onlyLength && (onlyLength!=1 || only[0]!='1')) return false;
    char option[4]={}; DWORD length=GetEnvironmentVariableA("TRACE_RW_SPIKE_CALLSITE",option,sizeof(option));
    if(!length) return !onlyLength && !exactLength;
    if(length!=1 || option[0]!='1') return false;
    if(FAILED(runtime->QueryInterface(Info2,reinterpret_cast<void**>(&callsiteInfo)))) return false;
    callsiteEnabled=true; callsiteOnly=onlyLength==1; callsiteExact=callsiteOnly || exactLength==1; return true;
}
static HRESULT STDMETHODCALLTYPE CaptureCallsite(FunctionID function, UINT_PTR ip, UINT_PTR,
        ULONG, BYTE*, void* data) {
    auto* capture=static_cast<CallsiteCapture*>(data);
    // A transition frame (FunctionID 0) has no managed method identity. Do not
    // pretend that its native address is an emitter or skip managed ambiguity.
    if(!function) return S_OK;
    if(capture->count==64) { capture->failure=4; return S_FALSE; }
    capture->frames[capture->count++]={function,ip};
    if(capture->count==capture->requested) { capture->complete=true; return S_FALSE; }
    return S_OK;
}
static uint32_t ResolveCallsite(const NativeCallsiteFrame& native, CallsiteFrame& frame,uint32_t* ilEnd=nullptr) {
    FunctionID function=native.function; UINT_PTR ip=native.ip;
    UINT_PTR klass=0; ModuleID module=0; mdToken token=0;
    using FunctionInfo=HRESULT (STDMETHODCALLTYPE*)(void*,FunctionID,UINT_PTR*,ModuleID*,mdToken*);
    if(FAILED(InfoSlot<FunctionInfo>(15)(info,function,&klass,&module,&token))) return 51;
    // GetModuleMetaData requires a profiler callback, not an application P/Invoke.
    // Resolve only actual CLR ModuleLoadFinished identities cached by that callback.
    if(!CallsiteLockShared(&callsiteModuleLock)) return 52;
    bool found=false;
    for(uint32_t i=0;i<callsiteModuleCount;i++) if(callsiteModules[i].module==module && module) {
        if(found) { ReleaseSRWLockShared(&callsiteModuleLock); return 53; }
        frame.mvid=callsiteModules[i].mvid; found=true;
    }
    ReleaseSRWLockShared(&callsiteModuleLock);
    if(!found || IsEqualGUID(frame.mvid,GUID_NULL)) return 54;
    if((token&0xff000000)!=0x06000000) return 55;
    frame.token=token;
    CallsiteCode code={}; bool cached=false, duplicate=false;
    if(!CallsiteLockShared(&callsiteCodeLock)) return 56;
    for(uint32_t i=0;i<callsiteCodeCount;i++) if(callsiteCode[i].function==function) {
        if(cached) duplicate=true;
        code=callsiteCode[i]; cached=true;
    }
    ReleaseSRWLockShared(&callsiteCodeLock);
    // No nearest offset, guessed caller, or first map fallback. A frame whose
    // exact live IP maps to conflicting IL regions has flags=0 (unsupported).
    if(cached && !duplicate && ip>=code.start && ip-code.start<code.size) {
        uint32_t nativeOffset=static_cast<uint32_t>(ip-code.start); bool found=false, ambiguous=false;
        for(ULONG i=0;i<code.count;i++) if(nativeOffset>=code.maps[i].start && nativeOffset<code.maps[i].end) {
            if(code.maps[i].ilOffset>=0xfffffffdU) { ambiguous=true; continue; }
            if(found && frame.ilOffset!=code.maps[i].ilOffset) ambiguous=true;
            frame.ilOffset=code.maps[i].ilOffset; found=true;
        }
        if(found && !ambiguous) {
            frame.flags=1;
            if(ilEnd) {
                uint32_t end=0xffffffffU;
                for(ULONG i=0;i<code.count;i++) if(code.maps[i].ilOffset>frame.ilOffset && code.maps[i].ilOffset<0xfffffffdU &&
                    code.maps[i].ilOffset<end) end=code.maps[i].ilOffset;
                if(end!=0xffffffffU) *ilEnd=end;
            }
        }
    }
    SecureZeroMemory(&code,sizeof(code));
    return 0;
}
static uint32_t QueryCallsite(CallsiteFrame* destination,uint32_t capacity,uint32_t requested,uint32_t* count,uint32_t* ends=nullptr) {
    DWORD saved=GetLastError(); uint32_t result=0;
    if(count) *count=0;
    if(!destination || !count || capacity<1 || capacity>64 || requested<1 || requested>64) result=1;
    else if(capacity<requested) result=4;
    else if(!callsiteEnabled || !callsiteInfo || !RecordingNow() || callsiteModuleFault) result=2;
    else {
        using Snapshot=HRESULT (STDMETHODCALLTYPE*)(void*,UINT_PTR,void*,ULONG,void*,BYTE*,ULONG);
        auto snapshot=reinterpret_cast<Snapshot>((*reinterpret_cast<void***>(callsiteInfo))[36]);
        CallsiteCapture capture={}; capture.requested=requested;
        HRESULT hr=snapshot(callsiteInfo,0,reinterpret_cast<void*>(CaptureCallsite),0,&capture,nullptr,0);
        if(capture.failure) result=capture.failure;
        // A deliberate callback stop is accepted ONLY after all requested
        // consecutive managed frames were captured. Never accept an arbitrary
        // CLR abort or search past an unsupported immediate caller.
        else if(FAILED(hr) && !(static_cast<uint32_t>(hr)==0x80131361U && capture.complete)) result=static_cast<uint32_t>(hr);
        else if(!capture.complete || capture.count!=requested || !RecordingNow()) result=4;
        else {
            CallsiteFrame resolved[64]={};
            for(uint32_t i=0;i<capture.count && !result;i++) result=ResolveCallsite(capture.frames[i],resolved[i],ends?&ends[i]:nullptr);
            if(!result && RecordingNow() && !callsiteModuleFault) { memcpy(destination,resolved,capture.count*sizeof(CallsiteFrame)); *count=capture.count; }
            else if(!result) result=2;
            SecureZeroMemory(resolved,sizeof(resolved));
        }
        SecureZeroMemory(&capture,sizeof(capture));
    }
    SetLastError(saved); return result;
}
extern "C" __declspec(dllexport) uint32_t SpikeCallsite(CallsiteFrame* destination,uint32_t capacity,uint32_t requested,uint32_t* count) {
    return QueryCallsite(destination,capacity,requested,count);
}
// A box identity alone cannot distinguish a manually invoked continuation.
// Retain its consecutive physical callers at the real CLR entry callback.
// No address, argument or application-provided call stack is exported.
struct AsyncDispatchRecord { uint64_t invocation; uint32_t code,count; CallsiteFrame frames[4]; };
static_assert(sizeof(AsyncDispatchRecord)==144,"Identity-only dispatch ABI");
static AsyncDispatchRecord asyncDispatchRecords[1024];
static uint32_t asyncDispatchCount;
static void CaptureAsyncDispatch(uint32_t target) {
    if(!asyncEnabled||!callsiteEnabled)return;
    auto* thread=CurrentThread(false);
    if(!thread||!thread->depth||thread->frames[thread->depth-1].target!=target)return;
    AsyncDispatchRecord record={};record.invocation=thread->frames[thread->depth-1].invocation;
    record.code=QueryCallsite(record.frames,4,4,&record.count);
    AcquireSRWLockExclusive(&eventLock);
    // A full dispatch ledger denies only this invocation (no retained
    // dispatch match). It cannot poison unrelated existing request evidence.
    if(asyncDispatchCount<1024)asyncDispatchRecords[asyncDispatchCount++]=record;
    ReleaseSRWLockExclusive(&eventLock);
}
extern "C" __declspec(dllexport) uint32_t SpikeAsyncDispatchRead(AsyncDispatchRecord* destination,uint32_t capacity) {
    if(!destination||capacity>1024||SpikeAsyncState()!=1)return 0;
    AcquireSRWLockShared(&eventLock);
    uint32_t count=asyncDispatchCount;
    if(capacity<count)count=0;
    if(count)memcpy(destination,asyncDispatchRecords,count*sizeof(AsyncDispatchRecord));
    ReleaseSRWLockShared(&eventLock);return SpikeAsyncState()==1?count:0;
}
struct CallsiteRangeFrame { CallsiteFrame frame; uint32_t ilEnd,reserved; };
static_assert(sizeof(CallsiteRangeFrame)==40,"Identity-only IL region ABI");
extern "C" __declspec(dllexport) uint32_t SpikeCallsiteRanges(CallsiteRangeFrame* destination,uint32_t capacity,uint32_t requested,uint32_t* count) {
    DWORD saved=GetLastError();
    if(count) *count=0;
    if(!destination || !count || capacity<1 || capacity>64 || requested<1 || requested>64) {SetLastError(saved);return 1;}
    CallsiteFrame frames[64]={};uint32_t ends[64]={},captured=0;
    uint32_t result=QueryCallsite(frames,capacity,requested,&captured,ends);
    if(!result) {
        for(uint32_t i=0;i<captured;i++) destination[i]={frames[i],ends[i],0};
        *count=captured;
    }
    SecureZeroMemory(frames,sizeof(frames));SecureZeroMemory(ends,sizeof(ends));SetLastError(saved);return result;
}
extern "C" __declspec(dllexport) uint32_t SpikeCallsiteFault() { return static_cast<uint32_t>(callsiteModuleFault); }
extern "C" __declspec(dllexport) uint32_t SpikeCallsiteCodeCount() {
    if(!CallsiteLockShared(&callsiteCodeLock)) return 0;
    uint32_t count=callsiteCodeCount; ReleaseSRWLockShared(&callsiteCodeLock); return count;
}
