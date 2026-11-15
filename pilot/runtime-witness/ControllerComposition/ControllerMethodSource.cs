using System.Collections.Immutable;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;

namespace Trace.RuntimeWitness.ControllerComposition;

// Compiler-local facts, never operator supplied receipts. The MethodDef token
// is selected from the exact emitted PE by the complete semantic signature.
internal sealed record ControllerMethodSource(int Token,string Signature,ControllerSourceSubject Source,
    LinePosition Start,LinePosition End,string? PdbDocument=null)
{
    internal bool Contains(SequencePoint point)=>point.StartLine>0&&point.StartColumn>0&&
        new LinePosition(point.StartLine-1,point.StartColumn-1)>=Start&&
        new LinePosition(point.EndLine-1,point.EndColumn-1)<=End&&
        new LinePosition(point.EndLine-1,point.EndColumn-1)>=new LinePosition(point.StartLine-1,point.StartColumn-1);
}

internal static class ControllerMethodSources
{
    internal static Dictionary<int,ControllerMethodSource> Bind(CSharpCompilation compilation,byte[] image,
        IReadOnlySet<string>? originalPaths=null,string? sourceRoot=null)
    {
        var candidates=new Dictionary<string,ControllerMethodSource>(StringComparer.Ordinal);
        foreach(var tree in compilation.SyntaxTrees) {
            // Generated/remapped trees can reproduce bytes, never select a
            // controller source subject, including a generated Controller.
            if(originalPaths!=null&&!originalPaths.Contains(tree.FilePath))continue;
            var model=compilation.GetSemanticModel(tree);
            foreach(var syntax in tree.GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>()) {
                var symbol=model.GetDeclaredSymbol(syntax);
                // Generic source methods remain outside the existing profile.
                if(symbol==null||symbol.IsGenericMethod||symbol.IsVararg||symbol.ContainingType.IsGenericType||symbol.ContainingType.ContainingType!=null)
                    throw Refuse("METHOD_PROFILE");
                string signature=Key(TypeName(symbol.ContainingType),symbol.MetadataName,symbol.IsStatic,
                    symbol.Arity,(symbol.ReturnsByRef||symbol.ReturnsByRefReadonly?"&":"")+TypeName(symbol.ReturnType),
                    symbol.Parameters.Select(p=>(p.RefKind==RefKind.None?"":"&")+TypeName(p.Type)));
                var span=tree.GetText().Lines.GetLinePositionSpan(syntax.Span);
                var source=new ControllerSourceSubject(Convert.ToHexString(tree.GetText().GetChecksum().AsSpan()).ToLowerInvariant(),
                    syntax.Span.Start,syntax.Span.Length,sourceRoot==null?tree.FilePath:Path.GetRelativePath(sourceRoot,tree.FilePath).Replace('\\','/'));
                if(!candidates.TryAdd(signature,new(0,signature,source,span.Start,span.End,tree.FilePath)))throw Refuse("METHOD_AMBIGUOUS");
            }
        }
        using var pe=new PEReader(new MemoryStream(image,false));var reader=pe.GetMetadataReader();
        var provider=new SignatureTypes();var result=new Dictionary<int,ControllerMethodSource>();
        var matched=new HashSet<string>(StringComparer.Ordinal);
        foreach(var handle in reader.MethodDefinitions) {
            var method=reader.GetMethodDefinition(handle);
            string name=reader.GetString(method.Name);
            if(name is ".ctor" or ".cctor")continue;
            var signature=method.DecodeSignature(provider,0);
            string key=Key(provider.GetTypeFromDefinition(reader,method.GetDeclaringType(),0),name,
                !signature.Header.IsInstance,signature.GenericParameterCount,signature.ReturnType,signature.ParameterTypes);
            if(!candidates.TryGetValue(key,out var source))continue;
            if(!matched.Add(key))throw Refuse("METHOD_AMBIGUOUS");
            int token=MetadataTokens.GetToken(handle);result.Add(token,source with{Token=token});
        }
        if(matched.Count!=candidates.Count)throw Refuse("METHOD_IDENTITY");
        return result;
    }
    internal static bool Matches(MethodInfo method,ControllerMethodSource source)
    {
        if(method.MetadataToken!=source.Token||method.IsGenericMethod)return false;
        return source.Signature==Key(TypeName(method.DeclaringType!),method.Name,method.IsStatic,0,
            TypeName(method.ReturnType),method.GetParameters().Select(p=>TypeName(p.ParameterType)));
    }
    static string Key(string owner,string name,bool isStatic,int arity,string result,IEnumerable<string> parameters)
        =>owner+"::"+name+"`"+arity+(isStatic?"|static|":"|instance|")+result+"("+string.Join(",",parameters)+")";
    static string Named(string fullName)=>"["+fullName+"]";
    static string TypeName(ITypeSymbol type)
    {
        if(type.SpecialType!=SpecialType.None) {
            var primitive=type.SpecialType switch {
                SpecialType.System_Void=>"Void",SpecialType.System_Boolean=>"Boolean",SpecialType.System_Char=>"Char",
                SpecialType.System_SByte=>"SByte",SpecialType.System_Byte=>"Byte",SpecialType.System_Int16=>"Int16",
                SpecialType.System_UInt16=>"UInt16",SpecialType.System_Int32=>"Int32",SpecialType.System_UInt32=>"UInt32",
                SpecialType.System_Int64=>"Int64",SpecialType.System_UInt64=>"UInt64",SpecialType.System_Single=>"Single",
                SpecialType.System_Double=>"Double",SpecialType.System_String=>"String",SpecialType.System_Object=>"Object",
                SpecialType.System_IntPtr=>"IntPtr",SpecialType.System_UIntPtr=>"UIntPtr",_=>null};
            if(primitive!=null)return primitive;
        }
        if(type is IArrayTypeSymbol array)return TypeName(array.ElementType)+(array.IsSZArray?"[]":"[rank:"+array.Rank+"]");
        if(type is IPointerTypeSymbol pointer)return TypeName(pointer.PointedAtType)+"*";
        if(type is not INamedTypeSymbol named||named.TypeKind==TypeKind.Error)throw Refuse("METHOD_PROFILE");
        string owner=named.ContainingType!=null?TypeName(named.ContainingType):
            (named.ContainingNamespace.IsGlobalNamespace?"":named.ContainingNamespace.ToDisplayString()+".");
        // Nested generic signatures are conservatively outside this profile.
        if(named.ContainingType!=null)throw Refuse("METHOD_PROFILE");
        string definition=Named(owner+named.MetadataName);
        return named.IsGenericType?definition+"<"+string.Join(",",named.TypeArguments.Select(TypeName))+">":definition;
    }
    static string TypeName(Type type)
    {
        if(type.IsByRef)return "&"+TypeName(type.GetElementType()!);
        if(type.IsPointer)return TypeName(type.GetElementType()!)+"*";
        if(type.IsArray)return TypeName(type.GetElementType()!)+(type.IsSZArray?"[]":"[rank:"+type.GetArrayRank()+"]");
        if(type==typeof(void))return "Void";
        if(type.IsPrimitive||type==typeof(string)||type==typeof(object))return type.Name;
        return type.IsGenericType?Named(type.GetGenericTypeDefinition().FullName!)+"<"+string.Join(",",type.GetGenericArguments().Select(TypeName))+">":Named(type.FullName!);
    }
    sealed class SignatureTypes : ISignatureTypeProvider<string,int>
    {
        public string GetPrimitiveType(PrimitiveTypeCode code)=>code.ToString();
        public string GetTypeFromDefinition(MetadataReader reader,TypeDefinitionHandle handle,byte rawTypeKind) {
            var type=reader.GetTypeDefinition(handle);var parent=type.GetDeclaringType();
            return parent.IsNil?Named((reader.GetString(type.Namespace) is {Length:>0} ns?ns+".":"")+reader.GetString(type.Name)):
                GetTypeFromDefinition(reader,parent,rawTypeKind)[..^1]+"+"+reader.GetString(type.Name)+"]";
        }
        public string GetTypeFromReference(MetadataReader reader,TypeReferenceHandle handle,byte rawTypeKind) {
            var type=reader.GetTypeReference(handle);
            return type.ResolutionScope.Kind==HandleKind.TypeReference?
                GetTypeFromReference(reader,(TypeReferenceHandle)type.ResolutionScope,rawTypeKind)[..^1]+"+"+reader.GetString(type.Name)+"]":
                Named((reader.GetString(type.Namespace) is {Length:>0} ns?ns+".":"")+reader.GetString(type.Name));
        }
        public string GetTypeFromSpecification(MetadataReader reader,int context,TypeSpecificationHandle handle,byte rawTypeKind)
            =>reader.GetTypeSpecification(handle).DecodeSignature(this,context);
        public string GetSZArrayType(string element)=>element+"[]";
        public string GetArrayType(string element,ArrayShape shape)=>element+"[rank:"+shape.Rank+"]";
        public string GetByReferenceType(string element)=>"&"+element;
        public string GetPointerType(string element)=>element+"*";
        public string GetGenericInstantiation(string generic,ImmutableArray<string> arguments)=>generic+"<"+string.Join(",",arguments)+">";
        public string GetGenericMethodParameter(int context,int index)=>"!!"+index;
        public string GetGenericTypeParameter(int context,int index)=>"!"+index;
        // Distinct unsupported signatures cannot silently collapse to an
        // ordinary source signature. They will fail METHOD_IDENTITY.
        public string GetModifiedType(string modifier,string unmodified,bool required)=>"mod("+modifier+","+required+")"+unmodified;
        public string GetPinnedType(string element)=>"pinned("+element+")";
        public string GetFunctionPointerType(MethodSignature<string> signature)=>"function-pointer";
    }
    static InvalidOperationException Refuse(string code)=>new("UNVERIFIED_RW_S2_SOURCE_"+code);
}
