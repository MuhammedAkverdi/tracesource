using System.Diagnostics;
using System.IO.Pipes;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using Trace.RuntimeWitness;
using Trace.RuntimeWitness.ControllerComposition;

static class ParentLaunchTests
{
    static string Hash(string file)=>Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file))).ToLowerInvariant();
    internal static int Child(string[] args)
    {
        ControllerHostLaunchLease? host=null;ControllerParentLaunchLease? parent=null;
        try {
            string mode=args[1];
            var files=Enumerable.Range(0,4).Select(i=>new ControllerHostFile(args[5+i],args[9+i])).ToArray();
            host=new(files[1],files[2],files[3]);
            if(mode=="foreign-server") {
                using var server=WindowsPeer.Create(args[2]);
                using var ready=new NamedPipeClientStream(".",args[3],PipeDirection.Out);ready.Connect(10000);ready.WriteByte(1);ready.Flush();
                using var deadline=new CancellationTokenSource(15000);
                server.WaitForConnectionAsync(deadline.Token).GetAwaiter().GetResult();
                return 0;
            }
            if(mode=="wrong-hash")files[1]=files[1] with {Sha256=new string('0',64)};
            if(mode=="wrong-path")files[1]=files[1] with {File=files[2].File};
            if(mode=="closed-host")host.Dispose();
            string error="";
            try {parent=new(host,args[2],files);}
            catch(InvalidOperationException exception){error=exception.Message;}
            bool initial=parent?.Live==true;
            File.WriteAllText(args[4],JsonSerializer.Serialize(new {initial,error,claims=0}));
            using var control=new NamedPipeClientStream(".",args[3],PipeDirection.In);
            control.Connect(10000);int command=control.ReadByte();
            if(mode=="dispose-child")parent?.Dispose();
            if(mode=="close-selected")host.Dispose();
            bool final=parent?.Live==true,repeat=parent?.Live==true,selected=host.Live;
            File.WriteAllText(args[4],JsonSerializer.Serialize(new {initial,final,repeat,selected,error,claims=0,command}));
            return command==1?0:1;
        } catch{return 2;}
        finally{parent?.Dispose();host?.Dispose();}
    }
    internal static void Run(string output,Action<bool,string> check)
    {
        string original=Assembly.GetEntryAssembly()!.Location,directory=Path.Combine(output,"parent-binding");
        Directory.CreateDirectory(directory);
        foreach(string file in Directory.EnumerateFiles(Path.GetDirectoryName(original)!))
            if(Path.GetExtension(file) is ".dll" or ".json")File.Copy(file,Path.Combine(directory,Path.GetFileName(file)));
        string image=Path.Combine(directory,Path.GetFileName(original));
        var files=new[]{Environment.ProcessPath!,image,Path.ChangeExtension(image,"runtimeconfig.json"),Path.ChangeExtension(image,"deps.json")}
            .Select(f=>new ControllerHostFile(f,Hash(f))).ToArray();
        string[] Arguments(string mode,string endpoint,string control,string receipt)=>
            ["--parent-binding-child",mode,endpoint,control,receipt,..files.Select(f=>f.File),..files.Select(f=>f.Sha256)];
        ControllerPinnedLaunchLease Start(string mode,string endpoint,string control,string receipt)=>
            new(files[0],files[1],files[2],files[3],Arguments(mode,endpoint,control,receipt));
        foreach(string mode in new[]{"clean","disconnect","dispose-child","close-selected","wrong-hash","wrong-path","closed-host",
            "bad-version","bad-pin","bad-path-digest","old-ticks","old-child","short","untrusted-parent-shaped","fresh-clean"})
        {
            string endpoint="trace-parent-bind-"+Guid.NewGuid().ToString("N"),control="trace-parent-control-"+Guid.NewGuid().ToString("N");
            string receipt=Path.Combine(directory,mode+".json");
            using var deadline=new CancellationTokenSource(20000);
            using var command=new NamedPipeServerStream(control,PipeDirection.Out,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous);
            bool manual=mode is "bad-version" or "bad-pin" or "bad-path-digest" or "old-ticks" or "old-child" or "short" or "untrusted-parent-shaped";
            using var fake=manual?WindowsPeer.Create(endpoint):null;
            using var launch=Start(mode,endpoint,control,receipt);
            bool localRejection=mode is "wrong-hash" or "wrong-path" or "closed-host";
            if(!localRejection) {
                if(manual) {
                    fake!.WaitForConnectionAsync(deadline.Token).GetAwaiter().GetResult();
                    byte[] bytes=ControllerParentLaunchLease.Transcript(files,WindowsPeer.Ticks(Environment.ProcessId),launch.ChildStartTicks);
                    if(mode=="bad-version")bytes[0]=2;
                    if(mode=="bad-pin")bytes[49]^=1;
                    if(mode=="bad-path-digest")bytes[17]^=1;
                    if(mode=="old-ticks")bytes[1]^=1;
                    if(mode=="old-child")bytes[9]^=1;
                    if(mode=="short") {fake.Write(bytes,0,10);fake.Dispose();}
                    else {fake.Write(bytes);fake.Flush();}
                } else launch.BindAsync(endpoint,deadline.Token).GetAwaiter().GetResult();
            }
            command.WaitForConnectionAsync(deadline.Token).GetAwaiter().GetResult();
            bool accepted=mode is "clean" or "disconnect" or "dispose-child" or "close-selected" or "untrusted-parent-shaped" or "fresh-clean";
            using(var initial=JsonDocument.Parse(File.ReadAllText(receipt))) {
                check(initial.RootElement.GetProperty("initial").GetBoolean()==accepted,"parent_binding_initial_"+mode);
                check(initial.RootElement.GetProperty("claims").GetInt32()==0,"parent_binding_no_claim_"+mode);
                if(!accepted)check(initial.RootElement.GetProperty("error").GetString()=="UNVERIFIED_RW_S2_PARENT_LAUNCH_BINDING","parent_binding_error_"+mode);
            }
            if(mode=="disconnect") {
                launch.CloseBinding();
                check(launch.Live,"parent_binding_disconnect_preserves_pinned_child");
                try {using var writer=new FileStream(files[2].File,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);check(false,"parent_binding_disconnect_keeps_pin");}
                catch(IOException){check(true,"parent_binding_disconnect_keeps_pin");}
                try {launch.BindAsync(endpoint,deadline.Token).GetAwaiter().GetResult();check(false,"parent_binding_reissue_refused");}
                catch(InvalidOperationException exception){check(exception.Message=="UNVERIFIED_RW_S2_PINNED_LAUNCH_BINDING","parent_binding_reissue_refused");}
            }
            command.WriteByte(1);command.Flush();
            check(launch.WaitForExit(15000)&&launch.ExitCode==0&&!launch.Live,"parent_binding_child_exit_"+mode);
            using var final=JsonDocument.Parse(File.ReadAllText(receipt));var value=final.RootElement;
            bool live=accepted&&mode is not ("disconnect" or "dispose-child" or "close-selected");
            check(value.GetProperty("final").GetBoolean()==live&&value.GetProperty("repeat").GetBoolean()==live,"parent_binding_final_"+mode);
            check(value.GetProperty("selected").GetBoolean()==(mode is not ("closed-host" or "close-selected")),"parent_binding_independent_host_"+mode);
        }
        // The same user and mapped bootstrap are insufficient: the server
        // belongs to a sibling child, not the client's actual OS parent.
        {
            string endpoint="trace-parent-sibling-"+Guid.NewGuid().ToString("N"),ready="trace-parent-ready-"+Guid.NewGuid().ToString("N");
            using var deadline=new CancellationTokenSource(20000);
            using var signal=new NamedPipeServerStream(ready,PipeDirection.In,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous);
            using var server=Start("foreign-server",endpoint,ready,Path.Combine(directory,"unused.json"));
            signal.WaitForConnectionAsync(deadline.Token).GetAwaiter().GetResult();check(signal.ReadByte()==1,"parent_binding_foreign_server_ready");
            string control="trace-parent-control-"+Guid.NewGuid().ToString("N"),receipt=Path.Combine(directory,"foreign-server.json");
            using var command=new NamedPipeServerStream(control,PipeDirection.Out,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous);
            using var client=Start("clean",endpoint,control,receipt);
            command.WaitForConnectionAsync(deadline.Token).GetAwaiter().GetResult();
            using(var initial=JsonDocument.Parse(File.ReadAllText(receipt)))
                check(!initial.RootElement.GetProperty("initial").GetBoolean()&&initial.RootElement.GetProperty("error").GetString()==
                    "UNVERIFIED_RW_S2_PARENT_LAUNCH_BINDING","parent_binding_foreign_server_refused");
            command.WriteByte(1);command.Flush();
            check(client.WaitForExit(15000)&&client.ExitCode==0,"parent_binding_foreign_server_client_clean_exit");
            check(server.WaitForExit(15000)&&server.ExitCode==0,"parent_binding_foreign_server_clean_exit");
        }
        {
            string endpoint="trace-parent-cancel-"+Guid.NewGuid().ToString("N"),control="trace-parent-control-"+Guid.NewGuid().ToString("N");
            using var launch=Start("wrong-hash",endpoint,control,Path.Combine(directory,"cancel.json"));
            foreach(string invalid in new[]{"",new string('a',129),"bad\\endpoint","bad/endpoint","bad:endpoint"}) {
                try {launch.BindAsync(invalid,CancellationToken.None).GetAwaiter().GetResult();check(false,"parent_binding_invalid_endpoint");}
                catch(InvalidOperationException error){check(error.Message=="UNVERIFIED_RW_S2_PINNED_LAUNCH_BINDING","parent_binding_invalid_endpoint");}
            }
            using var collision=WindowsPeer.Create(endpoint);
            try {launch.BindAsync(endpoint,CancellationToken.None).GetAwaiter().GetResult();check(false,"parent_binding_first_instance_collision");}
            catch(InvalidOperationException error){check(error.Message=="UNVERIFIED_RW_S2_PINNED_LAUNCH_BINDING","parent_binding_first_instance_collision");}
            check(launch.Live,"parent_binding_collision_preserves_child");
        }
        {
            string endpoint="trace-parent-cancel-"+Guid.NewGuid().ToString("N"),control="trace-parent-control-"+Guid.NewGuid().ToString("N");
            using var launch=Start("wrong-hash",endpoint,control,Path.Combine(directory,"cancel-fresh.json"));
            using var canceled=new CancellationTokenSource();canceled.Cancel();
            try {launch.BindAsync(endpoint,canceled.Token).GetAwaiter().GetResult();check(false,"parent_binding_canceled_wait");}
            catch(InvalidOperationException error){check(error.Message=="UNVERIFIED_RW_S2_PINNED_LAUNCH_BINDING","parent_binding_canceled_wait");}
            check(launch.Live,"parent_binding_cancellation_preserves_child");
            try {using var released=WindowsPeer.Create(endpoint);check(true,"parent_binding_cancellation_releases_endpoint");}
            catch{check(false,"parent_binding_cancellation_releases_endpoint");}
        }
        // A foreign same-user client can open the name; actual pipe PID must
        // still equal the own launched child. No caller-supplied PID is used.
        {
            string endpoint="trace-parent-foreign-"+Guid.NewGuid().ToString("N"),control="trace-parent-control-"+Guid.NewGuid().ToString("N");
            using var deadline=new CancellationTokenSource(15000);
            using var launch=Start("wrong-hash",endpoint,control,Path.Combine(directory,"foreign.json"));
            Task binding=launch.BindAsync(endpoint,deadline.Token);
            using var foreign=new NamedPipeClientStream(".",endpoint,PipeDirection.In);foreign.Connect(10000);
            try {binding.GetAwaiter().GetResult();check(false,"parent_binding_foreign_client_refused");}
            catch(InvalidOperationException exception){check(exception.Message=="UNVERIFIED_RW_S2_PINNED_LAUNCH_BINDING","parent_binding_foreign_client_refused");}
            check(launch.Live,"parent_binding_foreign_client_preserves_child");
        }
        foreach(string file in files.Skip(1).Select(f=>f.File)) {
            using var writer=new FileStream(file,FileMode.Open,FileAccess.Write,FileShare.ReadWrite);
            check(true,"parent_binding_all_pins_released_"+Path.GetExtension(file));
        }
    }
}
