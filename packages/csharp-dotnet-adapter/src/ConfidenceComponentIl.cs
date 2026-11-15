// PE metadata and IL bytes only. Input assemblies are never loaded or executed.
namespace TraceCompiledMetadata {
using System;
using System.Linq;
using System.Collections.Generic;
using System.Collections.Immutable;
using System.Reflection;
using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;

static class ConfidenceComponentIl
{
    public sealed class Call {
        public string owner, name, assembly, token, signature, opcode;
        public int methodToken;
    }
    public sealed class Body {
        public bool complete = true;
        public List<Call> calls = new List<Call>();
        public List<string> strings = new List<string>();
    }
    sealed class Names : ISignatureTypeProvider<string, object> {
        public MetadataReader reader;
        public HashSet<string> untrustedAwaiters = new HashSet<string>();
        public static bool AwaiterName(string name) => name.StartsWith("System.Runtime.CompilerServices.TaskAwaiter") || name.StartsWith("System.Runtime.CompilerServices.ConfiguredTaskAwaitable");
        bool FrameworkScope(EntityHandle h) {
            var scope = Scope(h);
            if (scope.Kind != HandleKind.AssemblyReference) return false;
            var assembly = reader.GetAssemblyReference((AssemblyReferenceHandle)scope);
            var name = reader.GetString(assembly.Name); var bytes = reader.GetBlobBytes(assembly.PublicKeyOrToken);
            if ((assembly.Flags & AssemblyFlags.PublicKey) != 0) bytes = System.Security.Cryptography.SHA1.HashData(bytes).Reverse().Take(8).ToArray();
            var token = Convert.ToHexString(bytes).ToLowerInvariant();
            return (name == "System.Runtime" || name == "System.Threading.Tasks" || name == "System.Private.CoreLib") &&
                (token == "b03f5f7f11d50a3a" || token == "7cec85d7bea7798e" || token == "cc7b13ffcd2ddd51");
        }
        public string GetArrayType(string e, ArrayShape s) => e + "[]";
        public string GetByReferenceType(string e) => e + "&";
        public string GetFunctionPointerType(MethodSignature<string> s) => "FUNCTION_POINTER";
        public string GetGenericInstantiation(string t, ImmutableArray<string> a) => t + "<" + string.Join(",", a) + ">";
        public string GetGenericMethodParameter(object c, int i) => "!!" + i;
        public string GetGenericTypeParameter(object c, int i) => "!" + i;
        public string GetModifiedType(string m, string u, bool r) => u;
        public string GetPinnedType(string e) => e;
        public string GetPointerType(string e) => e + "*";
        public string GetPrimitiveType(PrimitiveTypeCode c) => "System." + c;
        public string GetSZArrayType(string e) => e + "[]";
        public string GetTypeFromDefinition(MetadataReader r, TypeDefinitionHandle h, byte k) {
            var t = r.GetTypeDefinition(h); var parent = t.GetDeclaringType();
            var ns = r.GetString(t.Namespace);
            var name = (parent.IsNil ? (ns.Length == 0 ? "" : ns + ".") : GetTypeFromDefinition(r, parent, 0) + "+") + r.GetString(t.Name);
            if (AwaiterName(name)) untrustedAwaiters.Add(name);
            return name;
        }
        public string GetTypeFromReference(MetadataReader r, TypeReferenceHandle h, byte k) {
            var t = r.GetTypeReference(h);
            var ns = r.GetString(t.Namespace);
            var name = (t.ResolutionScope.Kind == HandleKind.TypeReference ? GetTypeFromReference(r, (TypeReferenceHandle)t.ResolutionScope, 0) + "+" : ns.Length == 0 ? "" : ns + ".") + r.GetString(t.Name);
            if (AwaiterName(name) && !FrameworkScope(h)) untrustedAwaiters.Add(name);
            return name;
        }
        public string GetTypeFromSpecification(MetadataReader r, object c, TypeSpecificationHandle h, byte k) => r.GetTypeSpecification(h).DecodeSignature(this, c);
        public string Name(EntityHandle h) => h.Kind == HandleKind.TypeDefinition ? GetTypeFromDefinition(reader, (TypeDefinitionHandle)h, 0) :
            h.Kind == HandleKind.TypeReference ? GetTypeFromReference(reader, (TypeReferenceHandle)h, 0) :
            h.Kind == HandleKind.TypeSpecification ? GetTypeFromSpecification(reader, null, (TypeSpecificationHandle)h, 0) : "UNKNOWN";
        public EntityHandle Scope(EntityHandle h) {
            if (h.Kind == HandleKind.TypeReference) {
                var scope = reader.GetTypeReference((TypeReferenceHandle)h).ResolutionScope;
                return scope.Kind == HandleKind.TypeReference ? Scope(scope) : scope;
            }
            if (h.Kind == HandleKind.TypeSpecification) {
                var blob = reader.GetBlobReader(reader.GetTypeSpecification((TypeSpecificationHandle)h).Signature);
                if (blob.ReadByte() == 0x15) { blob.ReadByte(); return Scope(blob.ReadTypeHandle()); }
            }
            return default(EntityHandle);
        }
    }
    static readonly Dictionary<short, OpCode> ops = typeof(OpCodes).GetFields(BindingFlags.Public | BindingFlags.Static)
        .Where(f => f.FieldType == typeof(OpCode)).Select(f => (OpCode)f.GetValue(null)).ToDictionary(o => o.Value);
    static Call Target(MetadataReader r, Names names, EntityHandle h, string opcode) {
        if (h.Kind == HandleKind.MethodSpecification) h = r.GetMethodSpecification((MethodSpecificationHandle)h).Method;
        EntityHandle owner; string name; MethodSignature<string> signature;
        if (h.Kind == HandleKind.MethodDefinition) {
            var m = r.GetMethodDefinition((MethodDefinitionHandle)h); owner = m.GetDeclaringType(); name = r.GetString(m.Name); signature = m.DecodeSignature(names, null);
        } else if (h.Kind == HandleKind.MemberReference) {
            var m = r.GetMemberReference((MemberReferenceHandle)h); owner = m.Parent; name = r.GetString(m.Name); signature = m.DecodeMethodSignature(names, null);
        } else throw new BadImageFormatException();
        var scope = names.Scope(owner);
        string assembly = r.GetString(r.GetAssemblyDefinition().Name), token = "";
        if (scope.Kind == HandleKind.AssemblyReference) {
            var a = r.GetAssemblyReference((AssemblyReferenceHandle)scope); assembly = r.GetString(a.Name);
            var bytes = r.GetBlobBytes(a.PublicKeyOrToken);
            if ((a.Flags & AssemblyFlags.PublicKey) != 0) bytes = System.Security.Cryptography.SHA1.HashData(bytes).Reverse().Take(8).ToArray();
            token = Convert.ToHexString(bytes).ToLowerInvariant();
        }
        return new Call { owner = names.Name(owner), name = name, assembly = assembly, token = token, opcode = opcode,
            signature = signature.ReturnType + "(" + string.Join(",", signature.ParameterTypes) + ")",
            methodToken = h.Kind == HandleKind.MethodDefinition ? MetadataTokens.GetToken(h) : 0 };
    }
    public static Body Read(PEReader pe, MetadataReader r, MethodDefinitionHandle entry, bool followHelpers = true) {
        var result = new Body(); var names = new Names { reader = r }; var seen = new HashSet<MethodDefinitionHandle>();
        var entryOwner = r.GetMethodDefinition(entry).GetDeclaringType();
        var stateOwners = new HashSet<EntityHandle>();
        void Visit(MethodDefinitionHandle handle, int depth) {
            if (!seen.Add(handle)) { result.complete = false; return; }
            if (depth > 3 || seen.Count > 48) { result.complete = false; return; }
            var method = r.GetMethodDefinition(handle);
            if (method.RelativeVirtualAddress == 0) { result.complete = false; return; }
            var stateMethods = new List<MethodDefinitionHandle>();
            // Exact attribute identity authorizes both state-field writes in the
            // kickoff and traversal of this method's own generated MoveNext.
            foreach (var h in method.GetCustomAttributes()) {
                var a = r.GetCustomAttribute(h); var ctor = Target(r, names, a.Constructor, "attribute");
                if (ctor.owner != "System.Runtime.CompilerServices.AsyncStateMachineAttribute" || ctor.token != "b03f5f7f11d50a3a") continue;
                var blob = r.GetBlobReader(a.Value); if (blob.ReadUInt16() != 1) throw new BadImageFormatException();
                var stateName = blob.ReadSerializedString()?.Split(',')[0];
                var states = r.TypeDefinitions.Where(t => names.Name(t).TrimStart('.') == stateName).ToArray();
                if (states.Length != 1) { result.complete = false; continue; }
                stateOwners.Add(states[0]);
                var moves = r.GetTypeDefinition(states[0]).GetMethods().Where(m => r.GetString(r.GetMethodDefinition(m).Name) == "MoveNext").ToArray();
                if (moves.Length != 1) result.complete = false; else stateMethods.Add(moves[0]);
            }
            var bytes = pe.GetMethodBody(method.RelativeVirtualAddress).GetILBytes();
            if (bytes.Length > 1024 * 1024) { result.complete = false; return; }
            for (int i = 0; i < bytes.Length;) {
                short code = bytes[i++]; if (code == 0xfe) code = (short)(0xfe00 | bytes[i++]);
                if (!ops.TryGetValue(code, out var op) || op.OpCodeType == OpCodeType.Nternal) throw new BadImageFormatException();
                int size = 0;
                switch (op.OperandType) {
                    case OperandType.InlineNone: break;
                    case OperandType.ShortInlineBrTarget: case OperandType.ShortInlineI: case OperandType.ShortInlineVar: size = 1; break;
                    case OperandType.InlineVar: size = 2; break;
                    case OperandType.InlineI8: case OperandType.InlineR: size = 8; break;
                    case OperandType.InlineSwitch:
                        if (i + 4 > bytes.Length) throw new BadImageFormatException();
                        int n = BitConverter.ToInt32(bytes, i); if (n < 0 || n > bytes.Length / 4) throw new BadImageFormatException(); size = 4 + n * 4; break;
                    default: size = 4; break;
                }
                if (i + size > bytes.Length) throw new BadImageFormatException();
                if (result.calls.Count > 4096 || result.strings.Count > 4096) { result.complete = false; return; }
                if (op == OpCodes.Ldstr) {
                    var value = r.GetUserString(MetadataTokens.UserStringHandle(BitConverter.ToInt32(bytes, i) & 0xffffff));
                    if (value.Length > 1024 * 1024) { result.complete = false; return; }
                    result.strings.Add(value);
                }
                if (op == OpCodes.Calli || op == OpCodes.Jmp || op == OpCodes.Ldftn || op == OpCodes.Ldvirtftn ||
                    op == OpCodes.Stsfld || op == OpCodes.Ldsfld || op == OpCodes.Ldsflda) result.complete = false;
                // Stores outside the component/state machine are effects even
                // without a call instruction. Opaque pointer writes stay unknown.
                if (op == OpCodes.Stobj || op == OpCodes.Cpobj || op == OpCodes.Cpblk || op == OpCodes.Initblk ||
                    op.Name.StartsWith("stind") || op.Name.StartsWith("stelem")) result.complete = false;
                if (op == OpCodes.Stfld || op == OpCodes.Ldflda) {
                    var field = MetadataTokens.EntityHandle(BitConverter.ToInt32(bytes, i));
                    EntityHandle owner = field.Kind == HandleKind.FieldDefinition ? r.GetFieldDefinition((FieldDefinitionHandle)field).GetDeclaringType() :
                        field.Kind == HandleKind.MemberReference ? r.GetMemberReference((MemberReferenceHandle)field).Parent : default(EntityHandle);
                    if (owner != entryOwner && owner != method.GetDeclaringType() && !stateOwners.Contains(owner)) result.complete = false;
                }
                if (op == OpCodes.Call || op == OpCodes.Callvirt || op == OpCodes.Newobj) {
                    var token = MetadataTokens.EntityHandle(BitConverter.ToInt32(bytes, i));
                    var target = Target(r, names, token, op.Name);
                    if (target.owner.StartsWith("System.Runtime.CompilerServices.AsyncTaskMethodBuilder") &&
                        (target.name == "Start" || target.name == "AwaitUnsafeOnCompleted" || target.name == "AwaitOnCompleted")) {
                        var arguments = token.Kind == HandleKind.MethodSpecification ? r.GetMethodSpecification((MethodSpecificationHandle)token).DecodeSignature(names, (object)null).ToArray() : Array.Empty<string>();
                        if (target.name == "Start") {
                            if (stateMethods.Count != 1 || arguments.Length != 1 || arguments[0] != names.Name(r.GetMethodDefinition(stateMethods[0]).GetDeclaringType())) result.complete = false;
                        } else {
                            if (!stateOwners.Contains(method.GetDeclaringType()) || arguments.Length != 2 || arguments[1] != names.Name(method.GetDeclaringType()) ||
                                !Names.AwaiterName(arguments[0]) || names.untrustedAwaiters.Any(n => arguments[0].StartsWith(n))) result.complete = false;
                        }
                    }
                    bool helper = false;
                    if (followHelpers && target.methodToken != 0) {
                        var h = (MethodDefinitionHandle)MetadataTokens.EntityHandle(target.methodToken); var m = r.GetMethodDefinition(h);
                        helper = m.GetDeclaringType() == entryOwner && (m.Attributes & MethodAttributes.MemberAccessMask) == MethodAttributes.Private && target.name != ".ctor";
                        if (helper) Visit(h, depth + 1);
                    }
                    if (!helper) result.calls.Add(target);
                }
                i += size;
            }
            foreach (var stateMethod in stateMethods) Visit(stateMethod, depth);
        }
        try {
            Visit(entry, 0);
        } catch (Exception e) when (e is BadImageFormatException || e is ArgumentException || e is InvalidOperationException || e is IndexOutOfRangeException || e is OverflowException) { result.complete = false; }
        return result;
    }
    public static Dictionary<string, Body> Methods(PEReader pe, MetadataReader reader, string qualifiedName) {
        try {
            var names = new Names { reader = reader };
            var types = reader.TypeDefinitions.Where(h => names.Name(h).TrimStart('.') == qualifiedName).ToArray();
            if (types.Length != 1) return new Dictionary<string, Body>();
            return reader.GetTypeDefinition(types[0]).GetMethods().GroupBy(h => reader.GetString(reader.GetMethodDefinition(h).Name))
                .Where(g => g.Count() == 1).ToDictionary(g => g.Key, g => Read(pe, reader, g.Single()));
        } catch (Exception e) when (!(e is OutOfMemoryException) && !(e is StackOverflowException)) {
            return new Dictionary<string, Body>();
        }
    }
}

// A separate executable owns only optional IL evidence. It cannot discard the
// metadata inventory even if compilation, parsing or one input body fails.
class ComponentIlProgram {
    class Binary { public string file, image; public string[] componentTypes, viewTypes; }
    class Request { public Binary[] binaries; }
    static void Main() {
        Console.InputEncoding = new System.Text.UTF8Encoding(false);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        var request = Newtonsoft.Json.JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());
        var files = new List<object>();
        foreach (var binary in request.binaries) {
            try {
                using var pe = new PEReader(new System.IO.MemoryStream(Convert.FromBase64String(binary.image)));
                var reader = pe.GetMetadataReader();
                var types = (binary.componentTypes ?? Array.Empty<string>()).Concat(binary.viewTypes ?? Array.Empty<string>()).Distinct()
                    .Select(name => new { name, methods = ConfidenceComponentIl.Methods(pe, reader, name) }).ToArray();
                files.Add(new { file = binary.file, types });
            } catch (Exception e) when (!(e is OutOfMemoryException) && !(e is StackOverflowException)) {
                files.Add(new { file = binary.file, types = Array.Empty<object>() });
            }
        }
        Console.Write(Newtonsoft.Json.JsonConvert.SerializeObject(new { files }));
    }
}
}
