using System.IO.Pipes;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using Trace.RuntimeWitness.ControllerComposition;

static class PinnedLaunchTests
{
    static string Hash(string file)=>Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file))).ToLowerInvariant();
    internal static int Child(string[] args) {
        try {
            // The child's FIRST work tries to mutate the launch inputs. No child
            // ControllerHostLaunchLease has acquired any handles at this point.
            int denied=0;
            foreach(string file in args.Skip(3).Take(4)) {
                try {using var write=new FileStream(file,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);return 2;}
                catch(IOException){denied++;}
                try {File.Move(file,file+".moved");return 3;}
                catch(IOException){denied++;}
            }
            using var selected=new ControllerHostLaunchLease(new(args[4],args[7]),new(args[5],args[8]),new(args[6],args[9]));
            File.WriteAllText(args[2],JsonSerializer.Serialize(new {state=selected.Live?"OBSERVED":"UNVERIFIED",denied,claims=0}));
            using var channel=new NamedPipeClientStream(".",args[1],PipeDirection.In);
            channel.Connect(10000);if(channel.ReadByte()!=1)return 4;
            return selected.Live?0:5;
        } catch {return 1;}
    }
    static void Locked(string file,Action<bool,string> check,string label) {
        try {using var write=new FileStream(file,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);check(false,label);}
        catch(IOException){check(true,label);}
    }
    static void Refused(Action create,string suffix,Action<bool,string> check,string label) {
        try {create();check(false,label);}
        catch(InvalidOperationException error){check(error.Message=="UNVERIFIED_RW_S2_PINNED_LAUNCH_"+suffix,label);}
    }
    internal static void Run(string output,Action<bool,string> check) {
        string host=Environment.ProcessPath!,original=Assembly.GetEntryAssembly()!.Location;
        string directory=Path.Combine(output,"pinned-parent");Directory.CreateDirectory(directory);
        foreach(string file in Directory.EnumerateFiles(Path.GetDirectoryName(original)!))
            if(Path.GetExtension(file) is ".dll" or ".json")File.Copy(file,Path.Combine(directory,Path.GetFileName(file)));
        string image=Path.Combine(directory,Path.GetFileName(original)),config=Path.ChangeExtension(image,"runtimeconfig.json"),deps=Path.ChangeExtension(image,"deps.json");
        var files=new[]{host,image,config,deps}.Select(f=>new ControllerHostFile(f,Hash(f))).ToArray();
        string pipeName="trace-pinned-launch-"+Guid.NewGuid().ToString("N"),receipt=Path.Combine(directory,"receipt.json");
        string[] args={"--pinned-launch-child",pipeName,receipt,host,image,config,deps,files[1].Sha256,files[2].Sha256,files[3].Sha256};
        ControllerPinnedLaunchLease Start(ControllerHostFile[]? selected=null,IReadOnlyList<string>? arguments=null) {
            selected??=files;return new(selected[0],selected[1],selected[2],selected[3],arguments??args);
        }
        using(var channel=new NamedPipeServerStream(pipeName,PipeDirection.Out,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous))
        using(var launch=Start()) {
            using var deadline=new CancellationTokenSource(15000);channel.WaitForConnectionAsync(deadline.Token).GetAwaiter().GetResult();
            using var document=JsonDocument.Parse(File.ReadAllText(receipt));var value=document.RootElement;
            check(value.GetProperty("state").GetString()=="OBSERVED"&&value.GetProperty("denied").GetInt32()==8,"parent_pins_before_child_first_work");
            check(value.GetProperty("claims").GetInt32()==0,"parent_launch_not_product_authority");
            check(launch.Live&&launch.ChildPid>0&&launch.ChildStartTicks>0,"parent_actual_child_identity");
            foreach(var file in files)Locked(file.File,check,"parent_live_pin_"+Path.GetExtension(file.File));
            // Independent concurrent launch remains alive after first Dispose.
            string siblingName="trace-pinned-launch-"+Guid.NewGuid().ToString("N");
            using(var siblingChannel=new NamedPipeServerStream(siblingName,PipeDirection.Out,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous))
            using(var sibling=Start(arguments:[args[0],siblingName,Path.Combine(directory,"sibling.json"),..args.Skip(3)])) {
                siblingChannel.WaitForConnectionAsync(deadline.Token).GetAwaiter().GetResult();
                int firstPid=launch.ChildPid;launch.Dispose();
                check(!launch.Live&&sibling.Live,"parent_dispose_independent_launch_preserved");
                bool dead;try {using var first=System.Diagnostics.Process.GetProcessById(firstPid);dead=first.HasExited;}catch(ArgumentException){dead=true;}
                check(dead,"parent_dispose_own_child_completed");
                Locked(config,check,"parent_independent_pin_retained");
                siblingChannel.WriteByte(1);siblingChannel.Flush();
                check(sibling.WaitForExit(15000)&&sibling.ExitCode==0&&!sibling.Live,"parent_natural_exit_revokes");
                sibling.Dispose();check(!sibling.Live,"parent_dispose_monotonic");
            }
        }
        foreach(string file in new[]{image,config,deps}) {
            using var write=new FileStream(file,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);
            check(true,"parent_pins_released_after_children_exit_"+Path.GetExtension(file));
        }
        for(int index=0;index<4;index++) {
            var wrong=(ControllerHostFile[])files.Clone();wrong[index]=wrong[index] with {Sha256=new string('0',64)};
            Refused(()=>{using var ignored=Start(wrong);},"HASH",check,"parent_wrong_pin_before_creation_"+index);
            using var write=new FileStream(config,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);
            check(true,"parent_failed_pin_releases_prior_handles_"+index);
        }
        var malformed=(ControllerHostFile[])files.Clone();malformed[1]=malformed[1] with {Sha256="bad"};
        Refused(()=>{using var ignored=Start(malformed);},"HASH",check,"parent_malformed_pin");
        var relative=(ControllerHostFile[])files.Clone();relative[1]=relative[1] with {File="relative.dll"};
        Refused(()=>{using var ignored=Start(relative);},"PATH",check,"parent_relative_path");
        var alias=(ControllerHostFile[])files.Clone();alias[1]=alias[1] with {File=image+":stream"};
        Refused(()=>{using var ignored=Start(alias);},"PATH",check,"parent_alternate_stream_path");
        Refused(()=>{using var ignored=Start(arguments:["bad\0argument"]);},"ARGUMENTS",check,"parent_null_character_argument");
        using(var writer=new FileStream(config,FileMode.Open,FileAccess.Write,FileShare.ReadWrite))
            Refused(()=>{using var ignored=Start();},"INPUT_OR_START",check,"parent_preexisting_writer");
        // Same length, same PE/MVID left unchanged: config byte drift is caught
        // by the pre-creation pin, before the host can consume the changed file.
        byte[] clean=File.ReadAllBytes(config),mutation=(byte[])clean.Clone();mutation[0]^=1;File.WriteAllBytes(config,mutation);
        Refused(()=>{using var ignored=Start();},"HASH",check,"parent_precreation_config_drift");File.WriteAllBytes(config,clean);
        byte[] cleanImage=File.ReadAllBytes(image),mutatedImage=(byte[])cleanImage.Clone();mutatedImage[^1]^=1;
        using(var before=new System.Reflection.PortableExecutable.PEReader(new MemoryStream(cleanImage)))
        using(var after=new System.Reflection.PortableExecutable.PEReader(new MemoryStream(mutatedImage))) {
            var originalMetadata=System.Reflection.Metadata.PEReaderExtensions.GetMetadataReader(before);
            var changedMetadata=System.Reflection.Metadata.PEReaderExtensions.GetMetadataReader(after);
            check(originalMetadata.GetGuid(originalMetadata.GetModuleDefinition().Mvid)==
                changedMetadata.GetGuid(changedMetadata.GetModuleDefinition().Mvid),"parent_mutation_preserves_mvid_counterexample");
        }
        File.WriteAllBytes(image,mutatedImage);
        Refused(()=>{using var ignored=Start();},"HASH",check,"parent_same_mvid_pe_drift_before_creation");File.WriteAllBytes(image,cleanImage);
        foreach(string name in new[]{"DOTNET_ADDITIONAL_DEPS","DOTNET_STARTUP_HOOKS","CORECLR_ENABLE_PROFILING","COMPlus_ReadyToRun"}) {
            string? previous=Environment.GetEnvironmentVariable(name);
            try {Environment.SetEnvironmentVariable(name,"1");Refused(()=>{using var ignored=Start();},"ENVIRONMENT",check,"parent_unpinned_runtime_environment_"+name);}
            finally {Environment.SetEnvironmentVariable(name,previous);}
        }
        File.WriteAllText(Path.ChangeExtension(image,"runtimeconfig.dev.json"),"{}");
        Refused(()=>{using var ignored=Start();},"RESOLVER_PROFILE",check,"parent_unpinned_dev_config");File.Delete(Path.ChangeExtension(image,"runtimeconfig.dev.json"));
        // Clean -> negative -> fresh clean uses a real new dotnet child.
        using(var channel=new NamedPipeServerStream(pipeName,PipeDirection.Out,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous))
        using(var fresh=Start()) {
            using var deadline=new CancellationTokenSource(15000);channel.WaitForConnectionAsync(deadline.Token).GetAwaiter().GetResult();
            check(fresh.Live,"parent_fresh_clean_after_refusals");channel.WriteByte(1);channel.Flush();
            check(fresh.WaitForExit(15000)&&fresh.ExitCode==0&&!fresh.Live,"parent_fresh_child_clean_exit");
        }
        using(var channel=new NamedPipeServerStream(pipeName,PipeDirection.Out,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous))
        using(var terminated=Start()) {
            using var deadline=new CancellationTokenSource(15000);channel.WaitForConnectionAsync(deadline.Token).GetAwaiter().GetResult();
            using(var own=System.Diagnostics.Process.GetProcessById(terminated.ChildPid)) {own.Kill(true);own.WaitForExit();}
            check(!terminated.Live&&terminated.WaitForExit(0),"parent_external_child_exit_revokes");
            check(!terminated.Live,"parent_external_exit_monotonic");
            Locked(config,check,"parent_exit_retains_pin_until_dispose");
            terminated.Dispose();using var write=new FileStream(config,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);
            check(true,"parent_external_exit_dispose_releases_pin");
        }
    }
}
