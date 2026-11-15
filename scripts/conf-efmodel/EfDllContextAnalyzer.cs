// Input PE images are read only. No input assembly is loaded or executed.
static class EfDllContextAnalyzer
{
    public sealed class Proof {
        public bool present, modelSafe = true, writeSafe = true;
        public List<string> reasons = new List<string>();
        public List<object> members = new List<object>();
        public HashSet<string> discoveryTypes = new HashSet<string>();
        public HashSet<string> forwardingTypes = new HashSet<string>();
        public bool Discovers(IMethodSymbol method) {
            for (; method != null; method = method.OverriddenMethod) {
                var key = Key(method.ContainingType);
                if (discoveryTypes.Contains(key)) return true;
                if (!forwardingTypes.Contains(key)) break;
            }
            return false;
        }
    }
    sealed class Instruction { public int offset, end; public System.Reflection.Emit.OpCode op; public object operand; }
    static readonly Dictionary<short, System.Reflection.Emit.OpCode> Opcodes = typeof(System.Reflection.Emit.OpCodes).GetFields()
        .Where(f => f.FieldType == typeof(System.Reflection.Emit.OpCode)).Select(f => (System.Reflection.Emit.OpCode)f.GetValue(null)).ToDictionary(o => o.Value);
    static string Key(INamedTypeSymbol t) => t.OriginalDefinition.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat);
    static bool Same(ISymbol a, ISymbol b) => SymbolEqualityComparer.Default.Equals(a, b);
    static bool Ef(INamedTypeSymbol t) => t != null && !t.Locations.Any(l => l.IsInSource) && t.ContainingAssembly.Identity.Name.StartsWith("Microsoft.EntityFrameworkCore", StringComparison.Ordinal);
    static bool Context(INamedTypeSymbol t) { for (; t != null; t = t.BaseType) if (Ef(t) && Key(t) == "Microsoft.EntityFrameworkCore.DbContext") return true; return false; }
    static bool Relevant(IMethodSymbol m) => new[] { "OnModelCreating", "ConfigureConventions", "Set", "Entry" }.Contains(m.Name) ||
        m.Name.StartsWith("SaveChanges", StringComparison.Ordinal) || new[] { "Add", "Update", "Remove", "Attach" }.Any(n => m.Name.StartsWith(n, StringComparison.Ordinal));
    sealed class Image : IDisposable {
        public System.Reflection.PortableExecutable.PEReader pe;
        public System.Reflection.Metadata.MetadataReader reader;
        public IAssemblySymbol assembly;
        public Image(byte[] bytes, IAssemblySymbol a) { assembly = a; pe = new System.Reflection.PortableExecutable.PEReader(new MemoryStream(bytes)); reader = System.Reflection.Metadata.PEReaderExtensions.GetMetadataReader(pe); }
        public void Dispose() => pe.Dispose();
    }
    sealed class Types : System.Reflection.Metadata.ISignatureTypeProvider<ITypeSymbol, INamedTypeSymbol> {
        readonly Image image; readonly CSharpCompilation compilation;
        public ITypeParameterSymbol[] methodParameters;
        public Types(Image i, CSharpCompilation c) { image = i; compilation = c; }
        public ITypeSymbol GetArrayType(ITypeSymbol e, System.Reflection.Metadata.ArrayShape s) => compilation.CreateArrayTypeSymbol(e, s.Rank);
        public ITypeSymbol GetSZArrayType(ITypeSymbol e) => compilation.CreateArrayTypeSymbol(e);
        public ITypeSymbol GetByReferenceType(ITypeSymbol e) => e;
        public ITypeSymbol GetPointerType(ITypeSymbol e) => throw new BadImageFormatException();
        public ITypeSymbol GetFunctionPointerType(System.Reflection.Metadata.MethodSignature<ITypeSymbol> s) => throw new BadImageFormatException();
        public ITypeSymbol GetPinnedType(ITypeSymbol e) => throw new BadImageFormatException();
        public ITypeSymbol GetModifiedType(ITypeSymbol m, ITypeSymbol u, bool required) => throw new BadImageFormatException();
        public ITypeSymbol GetGenericInstantiation(ITypeSymbol t, System.Collections.Immutable.ImmutableArray<ITypeSymbol> args) => ((INamedTypeSymbol)t).Construct(args.ToArray());
        public ITypeSymbol GetGenericMethodParameter(INamedTypeSymbol c, int i) => methodParameters?[i] ?? throw new BadImageFormatException();
        public ITypeSymbol GetGenericTypeParameter(INamedTypeSymbol c, int i) => c?.TypeArguments[i] ?? throw new BadImageFormatException();
        public ITypeSymbol GetPrimitiveType(System.Reflection.Metadata.PrimitiveTypeCode code) => compilation.GetSpecialType((SpecialType)Enum.Parse(typeof(SpecialType), "System_" + code));
        public ITypeSymbol GetTypeFromSpecification(System.Reflection.Metadata.MetadataReader r, INamedTypeSymbol c, System.Reflection.Metadata.TypeSpecificationHandle h, byte k) => r.GetTypeSpecification(h).DecodeSignature(this, c);
        public ITypeSymbol GetTypeFromDefinition(System.Reflection.Metadata.MetadataReader r, System.Reflection.Metadata.TypeDefinitionHandle h, byte k) {
            var d = r.GetTypeDefinition(h); var parent = d.GetDeclaringType();
            var name = parent.IsNil ? r.GetString(d.Namespace) + "." + r.GetString(d.Name) : MetadataName((INamedTypeSymbol)GetTypeFromDefinition(r, parent, k)) + "+" + r.GetString(d.Name);
            return image.assembly.GetTypeByMetadataName(name.TrimStart('.')) ?? throw new BadImageFormatException();
        }
        public ITypeSymbol GetTypeFromReference(System.Reflection.Metadata.MetadataReader r, System.Reflection.Metadata.TypeReferenceHandle h, byte k) {
            var d = r.GetTypeReference(h); var scope = d.ResolutionScope;
            if (scope.Kind == System.Reflection.Metadata.HandleKind.TypeReference) {
                var parent = (INamedTypeSymbol)GetTypeFromReference(r, (System.Reflection.Metadata.TypeReferenceHandle)scope, k);
                return parent.GetTypeMembers(r.GetString(d.Name).Split('`')[0]).Single(t => t.MetadataName == r.GetString(d.Name));
            }
            if (scope.Kind != System.Reflection.Metadata.HandleKind.AssemblyReference) throw new BadImageFormatException();
            var a = r.GetAssemblyReference((System.Reflection.Metadata.AssemblyReferenceHandle)scope);
            var name = r.GetString(a.Name); var token = r.GetBlobBytes(a.PublicKeyOrToken);
            var assemblies = compilation.SourceModule.ReferencedAssemblySymbols.Where(x => x.Identity.Name == name && x.Identity.Version == a.Version &&
                x.Identity.CultureName == r.GetString(a.Culture) && token.SequenceEqual(x.Identity.PublicKeyToken)).ToArray();
            if (assemblies.Length != 1) throw new BadImageFormatException();
            var full = (r.GetString(d.Namespace) + "." + r.GetString(d.Name)).TrimStart('.');
            return assemblies[0].GetTypeByMetadataName(full) ?? assemblies[0].ResolveForwardedType(full) ?? throw new BadImageFormatException();
        }
        public ITypeSymbol Type(System.Reflection.Metadata.EntityHandle h, INamedTypeSymbol c) {
            switch(h.Kind) {
                case System.Reflection.Metadata.HandleKind.TypeDefinition: return GetTypeFromDefinition(image.reader, (System.Reflection.Metadata.TypeDefinitionHandle)h, 0);
                case System.Reflection.Metadata.HandleKind.TypeReference: return GetTypeFromReference(image.reader, (System.Reflection.Metadata.TypeReferenceHandle)h, 0);
                case System.Reflection.Metadata.HandleKind.TypeSpecification: return GetTypeFromSpecification(image.reader, c, (System.Reflection.Metadata.TypeSpecificationHandle)h, 0);
                default: throw new BadImageFormatException();
            }
        }
    }
    static string MetadataName(INamedTypeSymbol t) => t.ContainingType != null ? MetadataName(t.ContainingType) + "+" + t.MetadataName :
        (t.ContainingNamespace.IsGlobalNamespace ? "" : t.ContainingNamespace.ToDisplayString() + ".") + t.MetadataName;
    static List<Instruction> Instructions(Image image, System.Reflection.Metadata.MethodDefinition method) {
        if (method.RelativeVirtualAddress == 0 || (method.ImplAttributes & System.Reflection.MethodImplAttributes.CodeTypeMask) != System.Reflection.MethodImplAttributes.IL) throw new BadImageFormatException();
        var body = System.Reflection.Metadata.PEReaderExtensions.GetMethodBody(image.pe, method.RelativeVirtualAddress);
        var bytes = body.GetILBytes(); var result = new List<Instruction>();
        for (int p = 0; p < bytes.Length;) {
            var i = new Instruction { offset = p }; short code = bytes[p++]; if (code == 0xfe) code = (short)(0xfe00 | bytes[p++]);
            if (!Opcodes.TryGetValue(code, out i.op)) throw new BadImageFormatException();
            int size;
            switch(i.op.OperandType) {
                case System.Reflection.Emit.OperandType.InlineNone: size = 0; break;
                case System.Reflection.Emit.OperandType.ShortInlineI: case System.Reflection.Emit.OperandType.ShortInlineVar: case System.Reflection.Emit.OperandType.ShortInlineBrTarget: size = 1; break;
                case System.Reflection.Emit.OperandType.InlineVar: size = 2; break;
                case System.Reflection.Emit.OperandType.InlineI8: case System.Reflection.Emit.OperandType.InlineR: size = 8; break;
                case System.Reflection.Emit.OperandType.InlineSwitch: throw new BadImageFormatException();
                default: size = 4; break;
            }
            if (p + size > bytes.Length) throw new BadImageFormatException();
            i.operand = size == 1 ? (int)bytes[p] : size == 2 ? (int)BitConverter.ToUInt16(bytes, p) : size == 4 ? BitConverter.ToInt32(bytes, p) : null;
            p += size; i.end = p; result.Add(i);
        }
        if (result.Count == 0) throw new BadImageFormatException();
        return result;
    }
    static int Arg(Instruction i) => i.op.Name.StartsWith("ldarg.") && int.TryParse(i.op.Name.Substring(6), out int n) ? n :
        i.op.Name == "ldarg" || i.op.Name == "ldarg.s" ? (int)i.operand : -1;
    static IMethodSymbol ResolveMethod(Image image, Types types, int token, INamedTypeSymbol context) {
        var h = System.Reflection.Metadata.Ecma335.MetadataTokens.EntityHandle(token); var r = image.reader;
        if (h.Kind == System.Reflection.Metadata.HandleKind.MethodSpecification) {
            var spec = r.GetMethodSpecification((System.Reflection.Metadata.MethodSpecificationHandle)h);
            var args = spec.DecodeSignature(types, context).ToArray();
            return ResolveMethod(image, types, System.Reflection.Metadata.Ecma335.MetadataTokens.GetToken(spec.Method), context).Construct(args);
        }
        string name; INamedTypeSymbol owner; Func<System.Reflection.Metadata.MethodSignature<ITypeSymbol>> decode;
        if (h.Kind == System.Reflection.Metadata.HandleKind.MethodDefinition) {
            var m = r.GetMethodDefinition((System.Reflection.Metadata.MethodDefinitionHandle)h); name = r.GetString(m.Name);
            owner = (INamedTypeSymbol)types.Type(m.GetDeclaringType(), context); decode = () => m.DecodeSignature(types, owner);
        } else if (h.Kind == System.Reflection.Metadata.HandleKind.MemberReference) {
            var m = r.GetMemberReference((System.Reflection.Metadata.MemberReferenceHandle)h); name = r.GetString(m.Name);
            owner = types.Type(m.Parent, context) as INamedTypeSymbol; decode = () => m.DecodeMethodSignature(types, owner);
        } else throw new BadImageFormatException();
        var previous = types.methodParameters;
        var matches = new List<IMethodSymbol>();
        foreach (var method in owner.GetMembers(name).OfType<IMethodSymbol>()) {
            types.methodParameters = method.TypeParameters.ToArray();
            try {
                var sig = decode();
                if (method.Arity == sig.GenericParameterCount && method.Parameters.Length == sig.ParameterTypes.Length && method.IsStatic != sig.Header.IsInstance &&
                    Same(method.ReturnType, sig.ReturnType) && method.Parameters.Select(p => p.Type).Zip(sig.ParameterTypes, Same).All(b => b)) matches.Add(method);
            } catch (IndexOutOfRangeException) { }
        }
        types.methodParameters = previous;
        return matches.Single();
    }
    static bool Forward(List<Instruction> il, IMethodSymbol m, Image image, Types types, out int callIndex) {
        callIndex = -1; var code = il.Where(i => i.op.Name != "nop").ToList();
        if (m.OverriddenMethod == null || code.Count != m.Parameters.Length + 3 || code.Last().op.Name != "ret") return false;
        for (int n = 0; n <= m.Parameters.Length; n++) if (Arg(code[n]) != n) return false;
        var call = code[code.Count - 2]; if (call.op.Name != "call") return false;
        types.methodParameters = m.TypeParameters.ToArray();
        var target = ResolveMethod(image, types, (int)call.operand, m.ContainingType);
        types.methodParameters = null;
        var expected = m.Arity == 0 ? m.OverriddenMethod : m.OverriddenMethod.Construct(m.TypeParameters.Cast<ITypeSymbol>().ToArray());
        if (!Same(target, expected)) return false;
        callIndex = il.IndexOf(call); return true;
    }
    static bool Trusted(IMethodSymbol m, string ns) => m != null && m.ContainingNamespace.ToDisplayString().StartsWith(ns, StringComparison.Ordinal) &&
        new[] { "System.Private.CoreLib", "System.Runtime", "System.Linq.Expressions", "System.Collections" }.Contains(m.ContainingAssembly.Identity.Name);
    // A stack grammar proves the receiver and assembly argument, rather than
    // accepting a method-name allow list (which could apply another assembly).
    static bool ModelBody(List<Instruction> il, IMethodSymbol m, Image image, Types types, INamedTypeSymbol derived, Proof proof) {
        var stack = new Stack<string>(); var locals = new Dictionary<int,string>(); bool applied = false, filtered = false, forwarded = false;
        string Pop() => stack.Count > 0 ? stack.Pop() : throw new BadImageFormatException();
        foreach (var i in il) {
            var op = i.op.Name;
            if (op == "nop") continue;
            var arg = Arg(i); if (arg >= 0) { stack.Push(arg == 0 ? "this" : arg == 1 ? "model" : "unknown"); continue; }
            if (op == "ret") { if (stack.Count != 0 || i != il.Last()) return false; continue; }
            if (op == "pop") { Pop(); continue; }
            if (op == "dup") { stack.Push(stack.Peek()); continue; }
            if (op.StartsWith("ldloc") || op.StartsWith("stloc")) {
                int n = op.Length > 6 && int.TryParse(op.Substring(6), out var shortN) ? shortN : (int)i.operand;
                if (op.StartsWith("ldloc")) stack.Push(locals.TryGetValue(n, out var v) ? v : throw new BadImageFormatException()); else locals[n] = Pop(); continue;
            }
            if (op == "ldnull") { stack.Push("null"); continue; }
            if (op.StartsWith("ldc.i4")) { stack.Push("constant"); continue; }
            if (op == "ldstr") { stack.Push("constant"); continue; }
            if (op == "ldtoken") {
                var h = System.Reflection.Metadata.Ecma335.MetadataTokens.EntityHandle((int)i.operand);
                if (h.Kind == System.Reflection.Metadata.HandleKind.TypeDefinition || h.Kind == System.Reflection.Metadata.HandleKind.TypeReference || h.Kind == System.Reflection.Metadata.HandleKind.TypeSpecification) {
                    var type = types.Type(h, m.ContainingType); stack.Push(Same(type, derived) ? "derivedHandle" : "handle");
                } else if (h.Kind == System.Reflection.Metadata.HandleKind.MethodDefinition || h.Kind == System.Reflection.Metadata.HandleKind.MemberReference || h.Kind == System.Reflection.Metadata.HandleKind.FieldDefinition) stack.Push("handle");
                else return false;
                continue;
            }
            if (op == "box" && stack.Count > 0 && stack.Peek() == "constant") continue;
            if (op == "castclass" && stack.Count > 0 && new[] { "handle", "expression" }.Contains(stack.Peek())) continue;
            if (op == "newarr") { Pop(); stack.Push("expressionArray"); continue; }
            if (op == "stelem.ref") { var value = Pop(); Pop(); var array = Pop(); if (array != "expressionArray" || value != "expression") return false; continue; }
            if (op != "call" && op != "callvirt") return false;
            var target = ResolveMethod(image, types, (int)i.operand, m.ContainingType);
            var args = new string[target.Parameters.Length]; for (int n = args.Length-1; n >= 0; n--) args[n] = Pop();
            var receiver = target.IsStatic ? null : Pop(); string returns = "unknown";
            if (Same(target, m.OverriddenMethod) && op == "call" && receiver == "this" && args.SequenceEqual(new[] { "model" })) { forwarded = true; }
            else if (Trusted(target, "System") && target.ContainingType.SpecialType == SpecialType.System_Object && target.Name == "GetType" && receiver == "this") returns = "derivedType";
            else if (Trusted(target, "System") && target.ContainingType.ToDisplayString() == "System.Type" && target.Name == "GetTypeFromHandle") returns = args[0] == "derivedHandle" ? "derivedType" : "type";
            else if (Trusted(target, "System") && target.ContainingType.ToDisplayString() == "System.Type" && target.Name == "get_Assembly" && receiver == "derivedType") returns = "derivedAssembly";
            else if (Ef(target.ContainingType) && target.ContainingType.ToDisplayString() == "Microsoft.EntityFrameworkCore.ModelBuilder" && target.Name == "ApplyConfigurationsFromAssembly" &&
                receiver == "model" && args.Length == 2 && args[0] == "derivedAssembly" && args[1] == "null") { returns = "model"; applied = true; }
            else if (Ef(target.ContainingType) && target.ContainingType.ToDisplayString() == "Microsoft.EntityFrameworkCore.ModelBuilder" && target.Name == "Entity" && target.Arity == 1 && args.Length == 0 && receiver == "model") returns = "entityBuilder";
            else if (Ef(target.ContainingType) && target.ContainingType.OriginalDefinition.ToDisplayString() == "Microsoft.EntityFrameworkCore.Metadata.Builders.EntityTypeBuilder<TEntity>" &&
                target.Name == "HasQueryFilter" && receiver == "entityBuilder" && args.SequenceEqual(new[] { "expression" })) { returns = "entityBuilder"; filtered = true; }
            else if (Trusted(target, "System.Linq.Expressions") && target.ContainingType.ToDisplayString() == "System.Linq.Expressions.Expression" &&
                new[] { "Parameter", "Property", "Field", "Not", "Equal", "NotEqual", "GreaterThan", "GreaterThanOrEqual", "LessThan", "LessThanOrEqual", "Constant", "Lambda", "Convert", "AndAlso", "OrElse" }.Contains(target.Name)) returns = "expression";
            else if (Trusted(target, "System.Reflection") && new[] { "GetMethodFromHandle", "GetFieldFromHandle" }.Contains(target.Name)) returns = "handle";
            else if (Trusted(target, "System") && target.ContainingType.ToDisplayString() == "System.Array" && target.Name == "Empty") returns = "expressionArray";
            else return false;
            if (!target.ReturnsVoid) stack.Push(returns);
        }
        if (!forwarded) return false;
        proof.forwardingTypes.Add(Key(m.ContainingType));
        if (applied) proof.discoveryTypes.Add(Key(m.ContainingType));
        if (filtered) proof.reasons.Add("DLL_BASE_CONTEXT_QUERY_FILTER_ONLY");
        return true;
    }
    static bool Scalar(ITypeSymbol type) => type.SpecialType != SpecialType.None && type.SpecialType != SpecialType.System_Object ||
        type.ToDisplayString() == "System.DateTime" || type.ToDisplayString() == "System.DateTimeOffset" || type.TypeKind == TypeKind.Enum;
    // Setters on arbitrary types can execute code. Only the compiler's exact
    // scalar auto-property shape is accepted as an audit field assignment.
    static bool AutoProperty(IMethodSymbol method, Image image, Types types) {
        if (!Same(method.ContainingAssembly, image.assembly) || Context(method.ContainingType) || method.IsStatic ||
            method.IsVirtual && !method.IsSealed && !method.ContainingType.IsSealed ||
            !(method.AssociatedSymbol is IPropertySymbol property) || !Scalar(property.Type)) return false;
        var handles = image.reader.TypeDefinitions.Where(h => Same(types.Type(h, method.ContainingType), method.ContainingType.OriginalDefinition)).ToArray();
        if (handles.Length != 1) return false;
        foreach (var h in image.reader.GetTypeDefinition(handles[0]).GetMethods()) {
            var def = image.reader.GetMethodDefinition(h);
            if (image.reader.GetString(def.Name) != method.MetadataName) continue;
            if (!Same(ResolveMethod(image, types, System.Reflection.Metadata.Ecma335.MetadataTokens.GetToken(h), method.ContainingType), method)) continue;
            var code = Instructions(image, def).Where(i => i.op.Name != "nop").ToList();
            bool setter = method.MethodKind == MethodKind.PropertySet;
            if (code.Count != (setter ? 4 : 3) || Arg(code[0]) != 0 || code.Last().op.Name != "ret" ||
                setter && Arg(code[1]) != 1 || code[code.Count-2].op.Name != (setter ? "stfld" : "ldfld")) return false;
            var fh = System.Reflection.Metadata.Ecma335.MetadataTokens.EntityHandle((int)code[code.Count-2].operand);
            if (fh.Kind != System.Reflection.Metadata.HandleKind.FieldDefinition) return false;
            var field = image.reader.GetFieldDefinition((System.Reflection.Metadata.FieldDefinitionHandle)fh);
            return image.reader.GetString(field.Name) == "<" + property.Name + ">k__BackingField" &&
                (field.Attributes & System.Reflection.FieldAttributes.Static) == 0;
        }
        return false;
    }
    static bool AuditBody(List<Instruction> il, IMethodSymbol method, Image image, Types types) {
        if (method.IsAsync || method.OverriddenMethod == null) return false;
        var code = il.Where(i => i.op.Name != "nop").ToList();
        // Every return must be the final, exact base forwarding tail. Branches
        // cannot enter the tail or change/reorder the forwarded arguments.
        int tail = code.Count - method.Parameters.Length - 3;
        if (tail <= 0 || !Forward(code.Skip(tail).ToList(), method, image, types, out _)) return false;
        int tailOffset = code[tail].offset; bool entries = false, assigned = false;
        var stack = new Stack<string>(); var locals = new Dictionary<int,string>();
        string Pop() => stack.Count > 0 ? stack.Pop() : throw new BadImageFormatException();
        foreach (var i in code.Take(tail)) {
            var op = i.op.Name;
            if (Arg(i) == 0) { stack.Push("this"); continue; }
            if (op.StartsWith("ldloc") || op.StartsWith("stloc")) {
                if (op.StartsWith("ldloca")) return false;
                int n = op.Length > 6 && int.TryParse(op.Substring(6), out var shortN) ? shortN : (int)i.operand;
                if (op.StartsWith("ldloc")) stack.Push(locals.TryGetValue(n, out var value) ? value : throw new BadImageFormatException()); else locals[n] = Pop();
                continue;
            }
            if (op == "call" || op == "callvirt") {
                var target = ResolveMethod(image, types, (int)i.operand, method.ContainingType);
                var args = new string[target.Parameters.Length]; for (int n = args.Length-1; n >= 0; n--) args[n] = Pop();
                var receiver = target.IsStatic ? null : Pop(); var returns = "scalar";
                var owner = target.ContainingType.OriginalDefinition.ToDisplayString();
                if (Ef(target.ContainingType) && owner == "Microsoft.EntityFrameworkCore.DbContext" && target.Name == "get_ChangeTracker" && receiver == "this") returns = "tracker";
                else if (Ef(target.ContainingType) && owner == "Microsoft.EntityFrameworkCore.ChangeTracking.ChangeTracker" && target.Name == "Entries" && receiver == "tracker" && args.Length == 0) { returns = "entries"; entries = true; }
                else if (Ef(target.ContainingType) && owner.StartsWith("Microsoft.EntityFrameworkCore.ChangeTracking.EntityEntry", StringComparison.Ordinal) && target.Name == "get_Entity" && receiver == "entry") returns = "entity";
                else if (Trusted(target, "System.Collections") && target.Name == "GetEnumerator" && receiver == "entries" && args.Length == 0 && owner.StartsWith("System.Collections.Generic.IEnumerable<", StringComparison.Ordinal)) returns = "enumerator";
                else if (Trusted(target, "System.Collections") && receiver == "enumerator" && args.Length == 0 &&
                    (owner.StartsWith("System.Collections.Generic.IEnumerator<", StringComparison.Ordinal) || owner == "System.Collections.IEnumerator") && new[] { "MoveNext", "get_Current" }.Contains(target.Name)) returns = target.Name == "get_Current" ? "entry" : "scalar";
                else if (Trusted(target, "System") && owner == "System.IDisposable" && target.Name == "Dispose" && receiver == "enumerator" && args.Length == 0) { }
                else if (Trusted(target, "System") && new[] { "System.DateTime", "System.DateTimeOffset" }.Contains(owner) && new[] { "get_UtcNow", "get_Now" }.Contains(target.Name) && args.Length == 0) { }
                else if (receiver == "entity" && args.All(a => a == "scalar" || a == "null") && AutoProperty(target, image, types)) assigned |= target.MethodKind == MethodKind.PropertySet;
                else return false;
                if (!target.ReturnsVoid) stack.Push(returns);
                continue;
            }
            if (i.op.OperandType == System.Reflection.Emit.OperandType.ShortInlineBrTarget || i.op.OperandType == System.Reflection.Emit.OperandType.InlineBrTarget) {
                int offset = i.end + (i.op.OperandType == System.Reflection.Emit.OperandType.ShortInlineBrTarget ? (sbyte)(int)i.operand : (int)i.operand);
                if (offset > tailOffset || !il.Any(n => n.offset == offset)) return false;
                if (i.op.FlowControl == System.Reflection.Emit.FlowControl.Cond_Branch) {
                    Pop(); if (!op.StartsWith("brtrue") && !op.StartsWith("brfalse")) Pop();
                }
                if (stack.Count != 0) return false;
                continue;
            }
            if (op.StartsWith("ldc.i4") || op == "ldstr") { stack.Push("scalar"); continue; }
            if (op == "ldnull") { stack.Push("null"); continue; }
            if (op == "dup") { stack.Push(stack.Peek()); continue; }
            if (op == "pop") { Pop(); continue; }
            if (op == "castclass" || op == "isinst") continue;
            if (new[] { "ceq", "cgt", "clt" }.Contains(op)) { Pop(); Pop(); stack.Push("scalar"); continue; }
            if (op == "endfinally" && stack.Count == 0) continue;
            return false;
        }
        if (stack.Count != 0) return false;
        return entries && assigned;
    }
    public static Proof Inspect(INamedTypeSymbol context, CSharpCompilation compilation, (PortableExecutableReference reference, byte[] image)[] binaries) {
        var proof = new Proof(); var chain = new List<INamedTypeSymbol>();
        for (var t = context.BaseType; t != null; t = t.BaseType) {
            if (Ef(t) && Key(t) == "Microsoft.EntityFrameworkCore.DbContext") break;
            if (!t.Locations.Any(l => l.IsInSource)) chain.Add(t);
        }
        if (chain.Count == 0) return proof;
        proof.present = true;
        if (!Context(context)) { proof.modelSafe = proof.writeSafe = false; return proof; }
        foreach (var type in chain) {
            try {
                var candidates = binaries.Where(b => Same(compilation.GetAssemblyOrModuleSymbol(b.reference), type.ContainingAssembly)).ToArray();
                if (candidates.Length != 1) throw new BadImageFormatException();
                using var image = new Image(candidates[0].image, type.ContainingAssembly); var types = new Types(image, compilation);
                var handles = image.reader.TypeDefinitions.Where(h => Same(types.Type(h, type), type.OriginalDefinition)).ToArray();
                if (handles.Length != 1) throw new BadImageFormatException();
                // Reference assemblies have stubs (sometimes throw-null bodies).
                if (type.ContainingAssembly.GetAttributes().Any(a => a.AttributeClass?.ToDisplayString() == "System.Runtime.CompilerServices.ReferenceAssemblyAttribute")) throw new BadImageFormatException();
                if (image.reader.GetTypeDefinition(handles[0]).GetMethods().Any(h => {
                    var d = image.reader.GetMethodDefinition(h);
                    return d.RelativeVirtualAddress == 0 && (d.Attributes & System.Reflection.MethodAttributes.Abstract) == 0;
                })) throw new BadImageFormatException();
                foreach (var member in type.GetMembers().OfType<IPropertySymbol>().Where(p => p.Type is INamedTypeSymbol n && Ef(n) && n.Name == "DbSet"))
                    proof.members.Add(new { type = Key(type), name = member.Name, kind = "DbSet", status = "METADATA" });
                foreach (var handle in image.reader.GetTypeDefinition(handles[0]).GetMethods()) {
                    var def = image.reader.GetMethodDefinition(handle); var name = image.reader.GetString(def.Name);
                    if (!type.GetMembers(name).OfType<IMethodSymbol>().Any(Relevant)) continue;
                    bool write = name.StartsWith("SaveChanges", StringComparison.Ordinal);
                    try {
                    var method = ResolveMethod(image, types, System.Reflection.Metadata.Ecma335.MetadataTokens.GetToken(handle), type);
                    var il = Instructions(image, def);
                    var safe = Forward(il, method, image, types, out _);
                    if (safe && name == "OnModelCreating") proof.forwardingTypes.Add(Key(type));
                    if (!safe && name == "OnModelCreating" && method.IsOverride && System.Reflection.Metadata.PEReaderExtensions.GetMethodBody(image.pe, def.RelativeVirtualAddress).ExceptionRegions.Length == 0)
                        safe = ModelBody(il, method, image, types, context, proof);
                    if (!safe && write && AuditBody(il, method, image, types)) { safe = true; proof.reasons.Add("DLL_BASE_SAVECHANGES_AUDIT_ONLY"); }
                    if (!safe) { if (write) proof.writeSafe = false; else proof.modelSafe = proof.writeSafe = false; }
                    proof.members.Add(new { type = Key(type), name, signature = method.ToDisplayString(), kind = "method", status = safe ? "PROVEN" : "UNVERIFIED" });
                    } catch (Exception e) when (e is BadImageFormatException || e is ArgumentException || e is InvalidOperationException || e is IndexOutOfRangeException || e is NotSupportedException) {
                        if (write) proof.writeSafe = false; else proof.modelSafe = proof.writeSafe = false;
                        proof.members.Add(new { type = Key(type), name, kind = "method", status = "UNVERIFIED" });
                    }
                }
            } catch (Exception e) when (e is BadImageFormatException || e is ArgumentException || e is InvalidOperationException || e is IndexOutOfRangeException || e is NotSupportedException) {
                proof.modelSafe = proof.writeSafe = false;
            }
        }
        proof.reasons.Add(proof.modelSafe ? proof.discoveryTypes.Count > 0 ? "DLL_BASE_CONTEXT_APPLY_DERIVED_CONFIGS" : "DLL_BASE_CONTEXT_IL_PASSTHROUGH" : "DLL_BASE_CONTEXT_EFFECT_UNAVAILABLE");
        if (!proof.writeSafe) proof.reasons.Add("DLL_BASE_SAVECHANGES_SIDE_EFFECT");
        return proof;
    }
}
