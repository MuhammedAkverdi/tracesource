using System.Reflection;
using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Razor.Hosting;

namespace Trace.RuntimeWitness.RazorFixture;

// Inspect the actual compiled fixture/PDB, without exporting IL/source/content.
// This measures symbol coverage only; metadata is not a build/source certificate.
internal static class CompilerEmitterProbe
{
    internal readonly record struct Coverage(int LiteralCalls,int HiddenLiteralCalls,
        int SourceVisibleLiteralCalls,int EncodedCalls,int SourceVisibleEncodedCalls,int SourceVisibleSequencePoints);
    private static readonly Dictionary<short,OpCode> OpCodesByValue=typeof(OpCodes).GetFields(BindingFlags.Public|BindingFlags.Static)
        .Where(f=>f.FieldType==typeof(OpCode)).Select(f=>(OpCode)f.GetValue(null)!).ToDictionary(o=>o.Value);

    internal static Coverage Read()
    {
        var assembly=typeof(CompilerEmitterProbe).Assembly;
        using var stream=File.OpenRead(Path.ChangeExtension(assembly.Location,".pdb"));
        using var provider=MetadataReaderProvider.FromPortablePdbStream(stream);
        var reader=provider.GetMetadataReader();
        var pages=new RazorCompiledItemLoader().LoadItems(assembly).Select(item=>item.Type).ToHashSet();
        bool PageOrNested(Type type) {
            for(Type? current=type;current!=null;current=current.DeclaringType) if(pages.Contains(current)) return true;
            return false;
        }
        int literal=0,hidden=0,visible=0,encoded=0,encodedVisible=0,visiblePoints=0;
        foreach(var type in assembly.GetTypes().Where(PageOrNested))
        foreach(var method in type.GetMethods(BindingFlags.Instance|BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.DeclaredOnly)) {
            byte[]? bytes=method.GetMethodBody()?.GetILAsByteArray(); if(bytes==null) continue;
            var information=reader.GetMethodDebugInformation(MetadataTokens.MethodDefinitionHandle(method.MetadataToken&0x00ffffff));
            var points=information.GetSequencePoints().ToArray();
            foreach(var point in points) {
                var document=point.Document.IsNil?information.Document:point.Document;
                if(!point.IsHidden && !document.IsNil && reader.GetString(reader.GetDocument(document).Name).EndsWith(".cshtml",StringComparison.OrdinalIgnoreCase)) visiblePoints++;
            }
            for(int cursor=0;cursor<bytes.Length;) {
                int offset=cursor;
                short key=bytes[cursor++]; if(key==0xfe) key=unchecked((short)(0xfe00|bytes[cursor++]));
                if(!OpCodesByValue.TryGetValue(key,out var opcode)) throw new InvalidDataException();
                int size=opcode.OperandType switch {
                    OperandType.InlineNone=>0,
                    OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar=>1,
                    OperandType.InlineVar=>2,
                    OperandType.InlineI8 or OperandType.InlineR=>8,
                    OperandType.InlineSwitch=>checked(4+4*BitConverter.ToInt32(bytes,cursor)),
                    OperandType.InlineBrTarget or OperandType.InlineField or OperandType.InlineI or OperandType.InlineMethod or
                        OperandType.InlineSig or OperandType.InlineString or OperandType.InlineTok or OperandType.InlineType or OperandType.ShortInlineR=>4,
                    _=>throw new InvalidDataException()
                };
                if(size<0 || cursor+size>bytes.Length) throw new InvalidDataException();
                if(opcode==OpCodes.Call || opcode==OpCodes.Callvirt) {
                    var called=method.Module.ResolveMethod(BitConverter.ToInt32(bytes,cursor),type.GetGenericArguments(),method.GetGenericArguments());
                    if(called?.DeclaringType==typeof(RazorPageBase) && (called.Name=="WriteLiteral" || called.Name=="Write")) {
                        SequencePoint? point=points.Where(p=>p.Offset<=offset).Select(p=>(SequencePoint?)p).LastOrDefault();
                        var document=point?.Document ?? default;
                        if(document.IsNil) document=information.Document;
                        bool sourceVisible=point!=null && !point.Value.IsHidden && !document.IsNil &&
                            reader.GetString(reader.GetDocument(document).Name).EndsWith(".cshtml",StringComparison.OrdinalIgnoreCase);
                        if(called.Name=="WriteLiteral") { literal++; if(sourceVisible) visible++; else hidden++; }
                        else { encoded++; if(sourceVisible) encodedVisible++; }
                    }
                }
                cursor+=size;
            }
        }
        return new Coverage(literal,hidden,visible,encoded,encodedVisible,visiblePoints);
    }
}
