using System.Reflection;
using Trace.RuntimeWitness.ControllerComposition;

namespace Trace.RuntimeWitness.Hosting;

internal static partial class ReceivingHost
{
    static ControllerApplicationAdmission? activeApplication;
    static ControllerHostLaunchLease? applicationHost;
    static ControllerParentLaunchLease? applicationParent;
    static bool applicationUsed;
    static readonly Dictionary<uint,MethodInfo> applicationTargets=[];
    static ControllerReceivingBinding? applicationBinding;
    static ControllerComposer? applicationComposer;
    static ControllerDestinationBinding? applicationDestination;
    static ControllerBrokerBinding? applicationBroker;
    static ControllerBrokerChannel? applicationChannel;
    internal static async Task<ControllerEntryResult> RunApplicationAsync(ControllerApplicationRecipe recipe,Assembly s1Hook,
        ControllerHostFile hook,ControllerHostFile bootstrap,ControllerHostFile configuration,ControllerHostFile dependencies,
        ControllerHostFile receiver,string[] arguments,Action<string,string>? observation=null)
    {
        string? aspnet=null,dotnet=null;
        bool environmentSet=false;
        try {
            lock(Sync) {
                if(!initialized||closed||installed||applicationUsed)throw new InvalidOperationException("UNVERIFIED_RW_S2_APPLICATION_ADMISSION");
                applicationUsed=true;
                // Existing Receiver pre-launch module pins cover this directory.
                // A recipe outside that actual deployment cannot introduce an
                // unregistered module into authenticated S1 action events.
                if(!string.Equals(Path.GetDirectoryName(Path.GetFullPath(recipe.Image)),
                    Path.GetDirectoryName(Path.GetFullPath(bootstrap.File)),StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("UNVERIFIED_RW_S2_APPLICATION_DEPLOYMENT");
                applicationHost=new(bootstrap,configuration,dependencies);
                var files=new[]{ControllerApplicationRecipeInput.Pin(Environment.ProcessPath!),bootstrap,configuration,dependencies};
                applicationParent=new(applicationHost,Environment.GetEnvironmentVariable("TRACE_RW_S2_PARENT_PIPE")??"",files);
                activeApplication=OpenApplication(recipe,s1Hook,hook,bootstrap,configuration,dependencies,receiver,applicationParent);
                var module=activeApplication.Assembly.ManifestModule;
                var launch=(Environment.GetEnvironmentVariable("TRACE_RW_SPIKE_TARGETS")??"").Split(',');
                var methods=launch.Select((target,index)=>(target,index)).Skip(1)
                    .Where(t=>t.target.StartsWith(module.ModuleVersionId.ToString("D")+":",StringComparison.Ordinal))
                    .Select(t=>(method:module.ResolveMethod(Convert.ToInt32(t.target[(t.target.IndexOf(':')+1)..],16)) as MethodInfo,index:(uint)t.index+1)).ToArray();
                var actions=methods.Where(t=>t.method?.DeclaringType!=null&&
                    typeof(Microsoft.AspNetCore.Mvc.ControllerBase).IsAssignableFrom(t.method.DeclaringType)&&t.method.IsPublic&&!t.method.IsStatic).ToArray();
                if(actions.Length==0||methods.Any(t=>t.method==null||!actions.Contains(t)&&
                    !actions.Any(a=>activeApplication.MatchesAsyncLaunchBody(a.method!,t.method!))))
                    throw new InvalidOperationException("UNVERIFIED_RW_S2_APPLICATION_TARGETS");
                for(int index=1;index<launch.Length;index++) {
                    string target=launch[index];
                    if(actions.Any(a=>a.index==(uint)index+1))
                        applicationTargets.Add((uint)index+1,(MethodInfo)module.ResolveMethod(Convert.ToInt32(target[(target.IndexOf(':')+1)..],16))!);
                }
                // Set the standard host identity before CreateBuilder, so MVC
                // discovery and configuration use the loaded application.
                aspnet=Environment.GetEnvironmentVariable("ASPNETCORE_APPLICATIONNAME");dotnet=Environment.GetEnvironmentVariable("DOTNET_APPLICATIONNAME");
                Environment.SetEnvironmentVariable("ASPNETCORE_APPLICATIONNAME",activeApplication.ApplicationName);
                Environment.SetEnvironmentVariable("DOTNET_APPLICATIONNAME",activeApplication.ApplicationName);environmentSet=true;
            }
            // FIRST_PIPE_INSTANCE is established before customer Main can run.
            // A pre-existing endpoint fails admission; it is never inherited.
            applicationChannel = new(activeApplication.Session, activeApplication.ProcessInstance, OpenControllerBrokerRead,
                () => applicationBroker?.LastGate ?? 1);
            observation?.Invoke("OBSERVED","RW_S2_APPLICATION_SOURCE_ADMITTED");
            return await activeApplication.RunAsync(arguments).ConfigureAwait(false);
        } catch(InvalidOperationException error) when(ApplicationAdmissionCode(error.Message)) {
            return new("UNVERIFIED",error.Message);
        } catch {return new("UNVERIFIED","UNVERIFIED_RW_S2_BOOTSTRAP_APPLICATION");}
        finally {
            lock(Sync) {
                applicationChannel?.Dispose();
                applicationBroker?.Dispose();applicationComposer?.Dispose();activeApplication?.Dispose();applicationParent?.Dispose();applicationHost?.Dispose();
                if(environmentSet) {
                    Environment.SetEnvironmentVariable("ASPNETCORE_APPLICATIONNAME",aspnet);
                    Environment.SetEnvironmentVariable("DOTNET_APPLICATIONNAME",dotnet);
                }
            }
        }
    }
    // Closed diagnostic vocabulary. Never persist an arbitrary application,
    // compiler or IO exception (which may contain customer data).
    static bool ApplicationAdmissionCode(string code)=>code is
        "UNVERIFIED_RW_S2_SOURCE_SOURCE_ENCODING" or "UNVERIFIED_RW_S2_SOURCE_SOURCE_REMAP" or
        "UNVERIFIED_RW_S2_SOURCE_REBUILD_MISMATCH" or "UNVERIFIED_RW_S2_SOURCE_PROFILE_UNSUPPORTED" or
        "UNVERIFIED_RW_S2_SOURCE_METHOD_PROFILE" or "UNVERIFIED_RW_S2_SOURCE_METHOD_AMBIGUOUS" or
        "UNVERIFIED_RW_S2_SOURCE_INPUT_HASH" or "UNVERIFIED_RW_S2_SOURCE_COMPILER_DIAGNOSTICS" or
        "UNVERIFIED_RW_S2_APPLICATION_DEPLOYMENT" or "UNVERIFIED_RW_S2_APPLICATION_ADMISSION" or "UNVERIFIED_RW_S2_APPLICATION_TARGETS";
    internal static object ReadApplication()
    {
        lock(Sync) {
            var read=Read();
            int subjects=activeApplication?.Live==true?read.Methods.Count(m=>{
                var module=activeApplication.Assembly.ManifestModule;
                return module.ModuleVersionId==m.Mvid&&module.ResolveMethod(m.MethodToken) is MethodInfo method&&
                    ((IControllerSourceLease)activeApplication).Subject(method)!=null;
            }):0;
            bool live=activeApplication?.Live==true;
            int boundSubjects=0;
            if(EnsureApplicationComposition())
                boundSubjects=runtime!.Snapshot().Count(r=>applicationBinding!.Read(r.Request)!=null);
            return new {live,subjects=live?subjects:0,requests=read.Requests,methods=read.Methods.Length,
                boundSubjects,state=read.State,code=read.Code,confirmedClaims=0};
        }
    }
    static bool EnsureApplicationComposition()
    {
        if(closed||!started||runtime==null||authority?.Live()!=true||activeApplication?.Live!=true||
            activeApplication.Session==Guid.Empty||activeApplication.ProcessInstance==Guid.Empty||applicationTargets.Count==0)return false;
        applicationBinding??=new(runtime,activeApplication,applicationTargets);
        applicationComposer??=new(activeApplication.Session,activeApplication.ProcessInstance,runtime,activeApplication,applicationTargets);
        applicationDestination??=new(runtime,activeApplication);
        applicationBroker??=new(runtime,activeApplication,applicationTargets);
        return activeApplication.Live;
    }
    // Native request and OS peer must be read in the actual S1-owned application
    // process. Returning an OBSERVED prerequisite never enables a capability.
    internal static ControllerDestinationSubject? ReadControllerDestination(BrowserRequestIdentity identity)
    {
        lock(Sync) {
            if(!EnsureApplicationComposition())return null;
            return applicationDestination!.Read(identity);
        }
    }
    // In-process server half of the broker. This cannot turn an imported root
    // enum or JSON into a CertifiedProduct root. Cross-process use still needs
    // the authenticated browser/root-ledger channel and a fresh G1 read.
    internal static ControllerBrokerBinding.ControllerBrokerReadHandle? OpenControllerBrokerRead(BrowserRequestIdentity identity)
    {
        lock(Sync) {
            if(!EnsureApplicationComposition())return null;
            return applicationBroker!.Open(identity);
        }
    }
    // Host-only live root seam; there is no JSON/public-event enable API. This
    // still rejects CertifiedProduct until native/browser/OS admission closes.
    internal static ControllerDecision ReadController(ITrustedBrowserRequest root)
    {
        lock(Sync) {
            if(!EnsureApplicationComposition())return new("UNVERIFIED","UNVERIFIED_RW_S2_APPLICATION_ADMISSION");
            var result=applicationComposer!.Read(root);
            if(!activeApplication!.Live)return new("UNVERIFIED","UNVERIFIED_RW_S2_APPLICATION_ADMISSION");
            return result;
        }
    }
    // Trusted bootstrap code supplies a recipe, never a JSON proof/source lease.
    // This seam cannot grant root, invocation, build or card capability. The
    // caller owns admission/Main and Receiver retains process ownership.
    internal static ControllerApplicationAdmission OpenApplication(ControllerApplicationRecipe recipe,Assembly s1Hook,
        ControllerHostFile hook,ControllerHostFile bootstrap,ControllerHostFile configuration,ControllerHostFile dependencies,
        ControllerHostFile receiver,ControllerParentLaunchLease? parent)
    {
        lock(Sync) {
            if(!initialized||closed||hookPin==null||nativePin==null)
                throw new InvalidOperationException("UNVERIFIED_RW_S2_APPLICATION_ADMISSION");
            return ControllerApplicationAdmission.Open(recipe,s1Hook,hook,bootstrap,configuration,dependencies,receiver,parent);
        }
    }
}
