using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
using Trace.RuntimeWitness;

// Offline deployment selection, never a source or runtime certificate. The
// application is read as metadata, never loaded or executed by this command.
internal static class S2TargetPlan
{
    internal static object Describe(string image)
    {
        using var bytes = new FileStream(image, FileMode.Open, FileAccess.Read, FileShare.Read);
        using var pe = new PEReader(bytes);
        var md = pe.GetMetadataReader();
        string symbols = Path.ChangeExtension(image, ".pdb");
        using var pdbBytes = new FileStream(symbols, FileMode.Open, FileAccess.Read, FileShare.Read);
        using var provider = MetadataReaderProvider.FromPortablePdbStream(pdbBytes);
        var pdb = provider.GetMetadataReader();
        var cv = pe.ReadDebugDirectory().Where(e => e.Type == DebugDirectoryEntryType.CodeView).ToArray();
        var id = pdb.DebugMetadataHeader!.Id.ToArray();
        if (cv.Length != 1 || id.Length != 20 || pe.ReadCodeViewDebugDirectoryData(cv[0]).Guid != new Guid(id.Take(16).ToArray()) ||
            cv[0].Stamp != BitConverter.ToUInt32(id, 16) || pe.ReadCodeViewDebugDirectoryData(cv[0]).Age != 1)
            throw new InvalidDataException();
        var methods = new List<object>();
        foreach (var handle in md.TypeDefinitions) {
            var type = md.GetTypeDefinition(handle);
            if (!type.GetDeclaringType().IsNil) continue;
            string name = md.GetString(type.Name), ns = md.GetString(type.Namespace);
            string full = ns.Length == 0 ? name : ns + "." + name;
            foreach (var methodHandle in type.GetMethods()) {
                var method = md.GetMethodDefinition(methodHandle);
                string methodName = md.GetString(method.Name);
                if (methodName == ".ctor" || methodName == ".cctor") continue;
                if (!name.EndsWith("Controller", StringComparison.Ordinal) && methodName != "<Main>$" && methodName != "Main") continue;
                if (name.EndsWith("Controller", StringComparison.Ordinal) &&
                    ((method.Attributes & MethodAttributes.MemberAccessMask) != MethodAttributes.Public ||
                     (method.Attributes & (MethodAttributes.Static | MethodAttributes.SpecialName)) != 0)) continue;
                var bodies = pdb.MethodDebugInformation.Select(h => (handle: h, kickoff: pdb.GetMethodDebugInformation(h).GetStateMachineKickoffMethod()))
                    .Where(x => x.kickoff == methodHandle).ToArray();
                if (bodies.Length > 1) throw new InvalidDataException();
                int? body = bodies.Length == 0 ? null : MetadataTokens.GetToken(bodies[0].handle.ToDefinitionHandle());
                methods.Add(new { type = full, name = methodName, metadataToken = MetadataTokens.GetToken(methodHandle), moveNextToken = body });
            }
        }
        object Target(MethodInfo m) => new { mvid = m.Module.ModuleVersionId.ToString("D"), token = m.MetadataToken };
        var builder = typeof(AsyncTaskMethodBuilder<>).GetMethod("GetStateMachineBox", BindingFlags.NonPublic | BindingFlags.Static)!;
        var box = typeof(AsyncTaskMethodBuilder<>).GetNestedTypes(BindingFlags.Public | BindingFlags.NonPublic)
            .Single(t => t.Name.StartsWith("AsyncStateMachineBox`", StringComparison.Ordinal));
        var dispatchers = box.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Where(m => m.Name == "MoveNext").OrderBy(m => m.GetParameters().Length).ToArray();
        if (dispatchers.Length != 2) throw new InvalidDataException();
        var completion = typeof(Task<>).GetMethod("TrySetResult", BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.DeclaredOnly)!;
        var protocol=Assembly.Load("Microsoft.AspNetCore.Server.Kestrel.Core")
            .GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.HttpProtocol",true)!;
        var responseCompletion=protocol.GetNestedTypes(BindingFlags.NonPublic)
            .Single(t=>t.Name.Contains("FireOnCompleted",StringComparison.Ordinal))
            .GetMethod("MoveNext",BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance)!;
        return new { mvid = md.GetGuid(md.GetModuleDefinition().Mvid).ToString("D"), imageSha256 = Wire.Sha256(image),
            symbolsSha256 = Wire.Sha256(symbols), methods,
            runtime = new { builder = Target(builder), dispatchers = dispatchers.Select(Target), completion = Target(completion),
                responseCompletion=Target(responseCompletion) } };
    }
}
