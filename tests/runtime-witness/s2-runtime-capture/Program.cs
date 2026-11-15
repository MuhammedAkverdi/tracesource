using System.Collections.Immutable;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Buffers.Binary;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Diagnostics;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Trace.RuntimeWitness.ControllerComposition;

static class Program
{
    static int passed;
    static string Hash(string file)=>Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file))).ToLowerInvariant();
    static void Check(bool value,string code) {if(!value)throw new InvalidOperationException(code);passed++;}
    static void Refused(Action action,string expected,string label) {
        try {action();Check(false,label);}catch(InvalidOperationException error){Check(error.Message==expected,label);}
    }
    static int childSequence;
    static void Loader(string entry,ControllerRuntimeInput[] inputs,string expected,string? preloaded=null) {
        string manifest=Path.Combine(Path.GetDirectoryName(entry)!,"inputs"+(++childSequence)+".json");
        File.WriteAllText(manifest,JsonSerializer.Serialize(inputs));
        Check(Child("--lease",entry,manifest,preloaded??"").Trim()==expected,expected);
    }
    static string Child(params string[] arguments) {
        var start=new ProcessStartInfo(Environment.ProcessPath!) {UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
        start.ArgumentList.Add(typeof(Program).Assembly.Location);
        foreach(string arg in arguments)start.ArgumentList.Add(arg);
        using var process=Process.Start(start)!;
        var stdout=process.StandardOutput.ReadToEndAsync();var stderr=process.StandardError.ReadToEndAsync();
        if(!process.WaitForExit(30000)){process.Kill(true);throw new InvalidOperationException("LOADER_CHILD_TIMEOUT");}
        Check(process.ExitCode==0&&stderr.Result.Length==0,"LOADER_CHILD_FAILED");
        return stdout.Result;
    }
    static string Emit(string directory,AssemblyName name,int value,string? dependency=null) {
        Directory.CreateDirectory(directory);
        string file=Path.Combine(directory,name.Name+".dll");
        var references=new List<MetadataReference>{MetadataReference.CreateFromFile(typeof(object).Assembly.Location)};
        if(dependency!=null)references.Add(MetadataReference.CreateFromFile(dependency));
        var options=new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary,deterministic:true);
        if(name.GetPublicKey() is {Length:>0} key)options=options.WithCryptoPublicKey(ImmutableArray.Create(key)).WithPublicSign(true);
        string source=$"[assembly:System.Reflection.AssemblyVersion(\"{name.Version??new Version(1,0,0,0)}\")] public static class Provider {{public static int Read()=>"+
            (dependency==null?value.ToString():"ProviderDependency.Read()")+";}";
        if(dependency!=null)source=source.Replace("class Provider ","class Entry ").Replace("ProviderDependency.Read()","Provider.Read()");
        using var stream=File.Create(file);
        Check(CSharpCompilation.Create(name.Name,[CSharpSyntaxTree.ParseText(source)],references,options).Emit(stream).Success,"EMIT");
        return file;
    }
    static string RewriteReference(string source,string destination,string name,int major,bool badToken=false) {
        byte[] bytes=File.ReadAllBytes(source);
        using(var pe=new System.Reflection.PortableExecutable.PEReader(new MemoryStream(bytes,false))) {
            var metadata=pe.GetMetadataReader();
            var handle=metadata.AssemblyReferences.Single(h=>metadata.GetString(metadata.GetAssemblyReference(h).Name)==name);
            int offset=pe.PEHeaders.MetadataStartOffset+metadata.GetTableMetadataOffset(TableIndex.AssemblyRef)+
                (MetadataTokens.GetRowNumber(handle)-1)*metadata.GetTableRowSize(TableIndex.AssemblyRef);
            BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(offset),checked((ushort)major));
            if(badToken) {
                var key=metadata.GetAssemblyReference(handle).PublicKeyOrToken;
                if(metadata.GetBlobBytes(key).Length!=8)throw new InvalidOperationException("REFERENCE_TOKEN_FIXTURE");
                bytes[pe.PEHeaders.MetadataStartOffset+metadata.GetHeapMetadataOffset(HeapIndex.Blob)+MetadataTokens.GetHeapOffset(key)+1]^=1;
            }
        }
        File.WriteAllBytes(destination,bytes);return destination;
    }
    static int Main(string[] args)
    {
        if(args.Length==2&&args[0]=="--probe-reference-identity") {
            using var input=JsonDocument.Parse(File.ReadAllBytes(args[1]));
            var runtime=input.RootElement.GetProperty("Runtime").Deserialize<ControllerRuntimeInput[]>()!.ToDictionary(r=>r.Name,StringComparer.OrdinalIgnoreCase);
            var queue=new Queue<string>();queue.Enqueue(input.RootElement.GetProperty("Image").GetString()!);var visited=new HashSet<string>();var differences=new List<object>();
            while(queue.TryDequeue(out var file)) {
                if(!visited.Add(file))continue;
                using var pe=new System.Reflection.PortableExecutable.PEReader(File.OpenRead(file));var metadata=pe.GetMetadataReader();
                foreach(var handle in metadata.AssemblyReferences) {
                    var reference=metadata.GetAssemblyReference(handle);string name=metadata.GetString(reference.Name);
                    if(!runtime.TryGetValue(name,out var selected))continue;
                    var actual=AssemblyName.GetAssemblyName(selected.File);
                    var expected=new AssemblyName{Name=name,Version=reference.Version,CultureName=metadata.GetString(reference.Culture)};
                    byte[] key=metadata.GetBlobBytes(reference.PublicKeyOrToken);
                    if((reference.Flags&AssemblyFlags.PublicKey)!=0)expected.SetPublicKey(key);else expected.SetPublicKeyToken(key);
                    if(expected.FullName!=actual.FullName)differences.Add(new{name,referenceVersion=expected.Version!.ToString(),actualVersion=actual.Version!.ToString(),
                        cultureEqual=(expected.CultureName??"")== (actual.CultureName??""),tokenEqual=(expected.GetPublicKeyToken()??[]).SequenceEqual(actual.GetPublicKeyToken()??[])});
                    queue.Enqueue(selected.File);
                }
            }
            Console.WriteLine(JsonSerializer.Serialize(new{scope="INPUT_ONLY_REFERENCE_IDENTITY",authority="NONE",confirmedClaims=0,differences}));return 0;
        }
        if(args.Length==3&&args[0]=="--select-private") {
            File.WriteAllText(args[2],JsonSerializer.Serialize(ControllerRuntimeCapture.Select([args[1],typeof(object).Assembly.Location],Path.Combine(Path.GetDirectoryName(args[1])!,"UnusedEntry.dll"))));
            return 0;
        }
        if(args.Length==3&&(args[0]=="--probe-recipe"||args[0]=="--probe-entry")) {
            const BindingFlags flags=BindingFlags.Static|BindingFlags.Instance|BindingFlags.NonPublic;
            string code="RECIPE_REBUILD_DIAGNOSTIC_FAILED";
            try {
                var type=Assembly.LoadFrom(Path.GetFullPath(args[1])).GetType("Trace.RuntimeWitness.ControllerComposition.ControllerApplicationRecipeInput",true)!;
                using var input=(IDisposable)type.GetMethod("Open",flags)!.Invoke(null,[Path.GetFullPath(args[2])])!;
                var recipe=type.GetProperty("Recipe",flags)!.GetValue(input)!;
                using var build=(IDisposable)recipe.GetType().GetMethod("Rebuild",flags)!.Invoke(recipe,null)!;
                code="RECIPE_REBUILD_DIAGNOSTIC_MATCH";
                if(args[0]=="--probe-entry") {
                    using var entry=(IDisposable)recipe.GetType().GetMethod("Load",flags)!.Invoke(recipe,[build])!;
                    code="RECIPE_ENTRY_DIAGNOSTIC_MATCH";
                }
            } catch(TargetInvocationException error) when(error.InnerException is InvalidOperationException inner) {
                // Fixed enums only. Never export exception/path/source text.
                var allowed=new[]{"SOURCE_ENCODING","SOURCE_REMAP","REBUILD_MISMATCH","PROFILE_UNSUPPORTED",
                    "METHOD_PROFILE","METHOD_AMBIGUOUS","METHOD_IDENTITY","INPUT_HASH","COMPILER_DIAGNOSTICS","SOURCE_PATH","COMPILER_REPLAY_PROFILE"};
                if(allowed.Any(c=>inner.Message=="UNVERIFIED_RW_S2_SOURCE_"+c))code=inner.Message;
                var dependencyCodes=new[]{"MISSING","IDENTITY","LIMIT","PRELOADED","LOAD_CONFLICT","CLOSURE","ATTACH","INPUT","PATH","HASH","CAPABILITY","FRAMEWORK_BINDING","NATIVE_PROFILE"};
                if(dependencyCodes.Any(c=>inner.Message=="UNVERIFIED_RW_S2_DEPENDENCY_"+c))code=inner.Message;
                var entryCodes=new[]{"ENTRY_PRELOADED","ENTRY_LOAD_CONFLICT","ENTRY_MISSING","ENTRY_PROFILE","LOAD_PROFILE","ARTIFACT_MISMATCH"};
                if(entryCodes.Any(c=>inner.Message=="UNVERIFIED_RW_S2_SOURCE_"+c))code=inner.Message;
            } catch { }
            Console.WriteLine(JsonSerializer.Serialize(new{code,scope="INPUT_ONLY_REBUILD",authority="NONE",confirmedClaims=0}));
            return code=="RECIPE_REBUILD_DIAGNOSTIC_FAILED"?1:0;
        }
        if(args.Length==4&&args[0]=="--lease") {
            try {
                if(args[3]!="")AssemblyLoadContext.Default.LoadFromAssemblyPath(args[3]);
                using var lease=new ControllerDependencyLease(args[1],Hash(args[1]),JsonSerializer.Deserialize<ControllerRuntimeInput[]>(File.ReadAllText(args[2]))!);
                Console.WriteLine("PASS");return 0;
            } catch(InvalidOperationException error) when(error.Message.StartsWith("UNVERIFIED_RW_S2_DEPENDENCY_",StringComparison.Ordinal)) {
                Console.WriteLine(error.Message);return 0;
            }
        }
        try {
            string root=Path.GetFullPath(args[0]);Directory.CreateDirectory(root);
            string application=Path.Combine(root,"Application.dll");
            // Same FullName, different bytes: only the actually loaded shared
            // framework module may win. Input order is deliberately reversed.
            var framework=typeof(Microsoft.Extensions.Logging.ILogger).Assembly;
            string alias=Emit(Path.Combine(root,"deployment"),framework.GetName(),73);
            Check(AssemblyName.GetAssemblyName(alias).FullName==framework.GetName().FullName,"SAME_FULLNAME");
            Check(Hash(alias)!=Hash(framework.Location),"DIFFERENT_BYTES");
            var actual=ControllerRuntimeCapture.Select([alias,framework.Location],application).Single();
            Check(actual.File==framework.Location&&actual.Sha256==Hash(framework.Location),"ACTUAL_LOADED_PATH_AND_HASH");
            Check(!AppDomain.CurrentDomain.GetAssemblies().Any(a=>a.Location==alias),"UNLOADED_DEPLOYMENT_ALIAS");
            var reverse=ControllerRuntimeCapture.Select([framework.Location,alias],application).Single();
            Check(reverse==actual,"ORDER_INDEPENDENT");

            var privateName=new AssemblyName("CapturePrivate");
            string original=Emit(Path.Combine(root,"private"),privateName,31);
            var selected=ControllerRuntimeCapture.Select([original,typeof(object).Assembly.Location],application);
            var pin=selected.Single(s=>s.Name==privateName.Name);
            Check(pin.File==original&&pin.Sha256==Hash(original),"PRIVATE_ACTUAL_PATH_AND_HASH");
            Check((int)AssemblyLoadContext.Default.Assemblies.Single(a=>a.GetName().Name==privateName.Name)
                .GetType("Provider")!.GetMethod("Read")!.Invoke(null,null)! == 31,"PRIVATE_ACTUAL_EXECUTION");
            string entry=Emit(Path.Combine(root,"entry"),new AssemblyName("CaptureEntry"),0,original);
            Loader(entry,selected,"PASS");
            var coreName=typeof(object).Assembly.GetName();
            string coreOnly=Emit(Path.Combine(root,"core-entry"),new AssemblyName("CaptureFrameworkBinding"),51);
            ControllerRuntimeInput[] coreInputs=[new(coreName.Name!,typeof(object).Assembly.Location,Hash(typeof(object).Assembly.Location))];
            string lower=RewriteReference(coreOnly,Path.Combine(root,"core-lower.dll"),coreName.Name!,coreName.Version!.Major-1);
            Loader(lower,coreInputs,"PASS");
            string future=RewriteReference(coreOnly,Path.Combine(root,"core-future.dll"),coreName.Name!,coreName.Version.Major+1);
            Loader(future,coreInputs,"UNVERIFIED_RW_S2_DEPENDENCY_FRAMEWORK_BINDING");
            string badToken=RewriteReference(coreOnly,Path.Combine(root,"core-token.dll"),coreName.Name!,coreName.Version.Major-1,true);
            Loader(badToken,coreInputs,"UNVERIFIED_RW_S2_DEPENDENCY_IDENTITY");
            string copiedCore=Path.Combine(root,"copied-core.dll");File.Copy(typeof(object).Assembly.Location,copiedCore);
            Loader(lower,[coreInputs[0] with{File=copiedCore}],"UNVERIFIED_RW_S2_DEPENDENCY_NATIVE_PROFILE");
            Loader(lower,[coreInputs[0] with{Sha256=new string('0',64)}],"UNVERIFIED_RW_S2_DEPENDENCY_HASH");
            string privateVersion=RewriteReference(entry,Path.Combine(root,"private-version.dll"),privateName.Name!,2);
            Loader(privateVersion,selected,"UNVERIFIED_RW_S2_DEPENDENCY_IDENTITY");
            var corrupted=selected.Select(s=>s.Name==privateName.Name?s with {Sha256=new string('0',64)}:s).ToArray();
            Loader(entry,corrupted,"UNVERIFIED_RW_S2_DEPENDENCY_HASH");

            // A deployment alias becoming the actual module does not inherit
            // the old pin. Same FullName is insufficient for source admission.
            string alternate=Emit(Path.Combine(root,"private-alternate"),privateName,32);
            var switched=selected.Select(s=>s.Name==privateName.Name?s with {File=alternate}:s).ToArray();
            Loader(entry,switched,"UNVERIFIED_RW_S2_DEPENDENCY_HASH");
            var repinned=selected.Select(s=>s.Name==privateName.Name?s with {File=alternate,Sha256=Hash(alternate)}:s).ToArray();
            Loader(entry,repinned,"UNVERIFIED_RW_S2_DEPENDENCY_PRELOADED",original);

            // Real file drift after capture, not a synthetic incorrect hash:
            // the capture child exits, the deployment file is replaced, and a
            // fresh admission process must reject the previously captured pin.
            var driftName=new AssemblyName("CaptureDiskDrift");
            string drift=Emit(Path.Combine(root,"drift"),driftName,41);
            string driftEntry=Emit(Path.Combine(root,"drift-entry"),new AssemblyName("CaptureDriftEntry"),0,drift);
            string driftManifest=Path.Combine(root,"captured-drift.json");
            Child("--select-private",drift,driftManifest);
            var captured=JsonSerializer.Deserialize<ControllerRuntimeInput[]>(File.ReadAllText(driftManifest))!;
            string replacement=Emit(Path.Combine(root,"drift-replacement"),driftName,42);
            File.Copy(replacement,drift,true);
            Check(Hash(drift)!=captured.Single(s=>s.Name==driftName.Name).Sha256,"ACTUAL_FILE_CHANGED_AFTER_CAPTURE");
            Loader(driftEntry,captured,"UNVERIFIED_RW_S2_DEPENDENCY_HASH");

            string ambiguous1=Emit(Path.Combine(root,"ambiguous1"),new AssemblyName("CaptureAmbiguous"),1);
            string ambiguous2=Emit(Path.Combine(root,"ambiguous2"),new AssemblyName("CaptureAmbiguous"),2);
            Refused(()=>ControllerRuntimeCapture.Select([ambiguous1,ambiguous2],application),
                "UNVERIFIED_RW_S2_RECIPE_CAPTURE_RUNTIME_ALIAS","UNRESOLVED_ALIAS_REFUSED");
            Check(!AppDomain.CurrentDomain.GetAssemblies().Any(a=>a.GetName().Name=="CaptureAmbiguous"),"NO_ARBITRARY_FIRST_CANDIDATE_LOAD");

            // Two files loaded in the same process, even across contexts, must
            // invalidate the selection instead of silently ignoring one.
            new AssemblyLoadContext("foreign-capture").LoadFromAssemblyPath(alias);
            Refused(()=>ControllerRuntimeCapture.Select([alias,framework.Location],application),
                "UNVERIFIED_RW_S2_RECIPE_CAPTURE_RUNTIME_ALIAS","TWO_LOADED_FILES_REFUSED");
            Console.WriteLine(System.Text.Json.JsonSerializer.Serialize(new {state="PASS",passed,failed=0,wrongConfirmed=0,confirmedClaims=0}));
            return 0;
        } catch(InvalidOperationException error) {
            Console.WriteLine(System.Text.Json.JsonSerializer.Serialize(new {state="FAIL",passed,failed=1,code=error.Message,wrongConfirmed=0,confirmedClaims=0}));return 1;
        }
    }
}
