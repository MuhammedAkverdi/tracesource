using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using Trace.RuntimeWitness.ControllerComposition;

static class HostLaunchTests
{
    static string Hash(string file)=>Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file))).ToLowerInvariant();
    internal static int Child(string[] args)
    {
        try {
            using var lease=new ControllerHostLaunchLease(new(args[1],args[4]),new(args[2],args[5]),new(args[3],args[6]));
            int checks=0;
            if(!lease.Live)return 2;checks++;
            foreach(string file in args.Skip(1).Take(3)) {
                try {using var write=new FileStream(file,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);return 3;}
                catch(IOException){checks++;}
            }
            lease.Dispose();if(lease.Live)return 4;checks++;
            Console.WriteLine(JsonSerializer.Serialize(new {state="OBSERVED",checks,claims=0}));return 0;
        } catch(InvalidOperationException error) {
            Console.WriteLine(JsonSerializer.Serialize(new {state="UNVERIFIED",code=error.Message,claims=0}));return 0;
        } catch {Console.WriteLine("{\"state\":\"UNVERIFIED\",\"code\":\"CHILD_FAILURE\",\"claims\":0}");return 1;}
    }
    internal static void Run(string output,Action<bool,string> check)
    {
        string image=Assembly.GetEntryAssembly()!.Location;
        string config=Path.ChangeExtension(image,"runtimeconfig.json"),deps=Path.ChangeExtension(image,"deps.json");
        var modes=new[]{"implicit","explicit","receiver-patch","receiver-short-name","receiver-major","receiver-duplicate","receiver-env","wrong-image","wrong-config","wrong-deps","hash-image","hash-config","hash-deps",
            "duplicate-json","unknown-property","additional-probing","framework-version","env-resolver","command-resolver","fresh-clean"};
        foreach(string mode in modes) {
            string directory=Path.Combine(output,"host-launch-"+mode);Directory.CreateDirectory(directory);
            string selectedConfig=config,selectedDeps=deps,claimedImage=image,claimedConfig=config,claimedDeps=deps;
            if(mode=="wrong-image") {claimedImage=Path.Combine(directory,Path.GetFileName(image));File.Copy(image,claimedImage);}
            if(mode=="wrong-config") {claimedConfig=Path.Combine(directory,"copied.runtimeconfig.json");File.Copy(config,claimedConfig);}
            if(mode=="wrong-deps") {claimedDeps=Path.Combine(directory,"copied.deps.json");File.Copy(deps,claimedDeps);}
            if(mode is "duplicate-json" or "unknown-property" or "additional-probing" or "framework-version") {
                selectedConfig=claimedConfig=Path.Combine(directory,"selected.runtimeconfig.json");
                string text=File.ReadAllText(config);
                text=mode switch {
                    "duplicate-json"=>text.Replace("\"tfm\":", "\"tfm\": \"net9.0\", \"tfm\":"),
                    "unknown-property"=>text.Replace("\"tfm\":", "\"unknown\": true, \"tfm\":"),
                    "additional-probing"=>text.Replace("\"tfm\":", "\"additionalProbingPaths\": [], \"tfm\":"),
                    _=>text.Replace("\"net9.0\"","\"net8.0\"")};
                File.WriteAllText(selectedConfig,text);
            }
            string[] hashes={Hash(claimedImage),Hash(claimedConfig),Hash(claimedDeps)};
            if(mode.StartsWith("hash-",StringComparison.Ordinal))hashes[mode=="hash-image"?0:mode=="hash-config"?1:2]=new string('0',64);
            var start=new ProcessStartInfo(mode=="receiver-short-name"?"dotnet":Environment.ProcessPath!) {UseShellExecute=false,RedirectStandardOutput=true,RedirectStandardError=true,CreateNoWindow=true};
            if(mode.StartsWith("receiver-",StringComparison.Ordinal)) {
                start.ArgumentList.Add("--roll-forward");start.ArgumentList.Add(mode=="receiver-major"?"LatestMajor":"LatestPatch");
                if(mode=="receiver-duplicate") {start.ArgumentList.Add("--roll-forward");start.ArgumentList.Add("LatestPatch");}
            } else if(mode!="implicit") {
                foreach(string arg in new[]{"exec","--runtimeconfig",selectedConfig,"--depsfile",selectedDeps})start.ArgumentList.Add(arg);
                if(mode=="command-resolver") {start.ArgumentList.Add("--additionalprobingpath");start.ArgumentList.Add(directory);}
            }
            foreach(string arg in new[]{image,"--host-launch-child",claimedImage,claimedConfig,claimedDeps}.Concat(hashes))start.ArgumentList.Add(arg);
            // Only owned fixture process environment changes; no production setting.
            start.Environment.Remove("DOTNET_ADDITIONAL_DEPS");start.Environment.Remove("DOTNET_SHARED_STORE");
            if(mode=="env-resolver")start.Environment["DOTNET_SHARED_STORE"]=directory;
            if(mode=="receiver-env")start.Environment["DOTNET_ROLL_FORWARD"]="LatestMajor";
            using var child=Process.Start(start)!;
            // Drain both pipes to avoid native-host diagnostics blocking a child.
            var stdout=child.StandardOutput.ReadToEndAsync();var stderr=child.StandardError.ReadToEndAsync();
            if(!child.WaitForExit(20000)) {child.Kill(true);child.WaitForExit();check(false,"host_launch_timeout_"+mode);continue;}
            string result=stdout.GetAwaiter().GetResult();_ = stderr.GetAwaiter().GetResult();
            check(child.ExitCode==0,"host_launch_child_exit_"+mode);
            if(child.ExitCode!=0)continue;
            using var document=JsonDocument.Parse(result);var value=document.RootElement;
            bool clean=mode is "implicit" or "explicit" or "receiver-patch" or "receiver-short-name" or "fresh-clean";
            check(value.GetProperty("state").GetString()==(clean?"OBSERVED":"UNVERIFIED"),"host_launch_actual_selection_"+mode);
            check(value.GetProperty("claims").GetInt32()==0,"host_launch_never_certifies_"+mode);
            if(clean)check(value.TryGetProperty("checks",out var count)&&count.GetInt32()==5,"host_launch_retained_pins_and_close_"+mode);
            else {
                string suffix=mode switch {"wrong-image" or "wrong-config" or "wrong-deps"=>"SELECTION",
                    "hash-image" or "hash-config" or "hash-deps"=>"HASH","duplicate-json"=>"JSON_DUPLICATE",
                    "unknown-property" or "additional-probing"=>"PROFILE","framework-version"=>"RUNTIME_PROFILE",
                    "env-resolver" or "receiver-env"=>"RESOLVER_PROFILE",
                    "command-resolver" or "receiver-major" or "receiver-duplicate"=>"COMMAND_PROFILE",_=>"PROFILE"};
                check(value.GetProperty("code").GetString()=="UNVERIFIED_RW_S2_HOST_LAUNCH_"+suffix,"host_launch_exact_refusal_"+mode);
            }
        }
    }
}
