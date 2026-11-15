using System.Reflection;
using System.Runtime.Loader;
using System.Text.Json;

int passed=0,failed=0;
var failures=new List<string>();
void Check(bool valid,string code){if(valid)passed++;else {failed++;failures.Add(code);}}
bool Rejected(Action action){try {action();return false;}catch(InvalidOperationException e){return e.Message==CompilerDependencyPin.Code;}}
using(var live=CompilerDependencyPin.Open(AppContext.BaseDirectory)) {
    Check(true,"actual_loaded_compiler_exact_pins");
    Check(Rejected(()=>CompilerDependencyPin.Open(Path.GetTempPath())),"missing_dependencies_rejected");
}
string scratch=Path.Combine(Path.GetTempPath(),"trace-compiler-pin-"+Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(scratch);
string[] files=["Microsoft.CodeAnalysis.dll","Microsoft.CodeAnalysis.CSharp.dll","Microsoft.CodeAnalysis.Razor.Compiler.dll"];
try {
    foreach(string file in files)File.Copy(Path.Combine(AppContext.BaseDirectory,file),Path.Combine(scratch,file));
    using(var pin=CompilerDependencyPin.Open(scratch,false)) {
        Check(true,"copied_dependency_same_bytes_and_full_version");
        bool writeDenied=false;
        try {using var writer=new FileStream(Path.Combine(scratch,files[0]),FileMode.Open,FileAccess.Write,FileShare.Read);}
        catch(IOException){writeDenied=true;}
        Check(writeDenied,"pinned_dependencies_stay_read_locked");
    }
    foreach(string file in files) {
        string path=Path.Combine(scratch,file);
        var bytes=File.ReadAllBytes(path);bytes[^1]^=1;File.WriteAllBytes(path,bytes);
        Check(AssemblyName.GetAssemblyName(path).FullName==AssemblyName.GetAssemblyName(Path.Combine(AppContext.BaseDirectory,file)).FullName,
            "modified_bytes_preserve_full_name_"+file);
        Check(Rejected(()=>CompilerDependencyPin.Open(scratch,false)),"same_version_different_bytes_rejected_"+file);
        File.Copy(Path.Combine(AppContext.BaseDirectory,file),path,true);
    }
    Check(Rejected(()=>CompilerDependencyPin.Open(scratch)),"different_loaded_path_rejected_despite_equal_bytes");
    var other=new AssemblyLoadContext("compiler-pin-fixture",true);
    try {
        // Load the fixture's pinned file, whose mapping is owned by this test
        // process. The temporary copied directory can still be removed.
        other.LoadFromAssemblyPath(Path.Combine(AppContext.BaseDirectory,files[0]));
        Check(Rejected(()=>CompilerDependencyPin.Open(AppContext.BaseDirectory)),"duplicate_loaded_compiler_identity_rejected");
    }finally{other.Unload();}
}finally{Directory.Delete(scratch,true);}
Console.WriteLine(JsonSerializer.Serialize(new {state=failed==0?"PASS":"FAIL",passed,failed,failures,
    authority="NONE",confirmedClaims=0,wrongConfirmed=0}));
return failed==0?0:1;
