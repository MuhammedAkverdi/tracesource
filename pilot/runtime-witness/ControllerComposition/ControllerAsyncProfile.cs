using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Runtime.CompilerServices;
using Microsoft.AspNetCore.Mvc;

namespace Trace.RuntimeWitness.ControllerComposition;

// Compiler/source prerequisite only. This object cannot certify execution,
// request ownership, continuation dispatch or successful Task completion.
internal sealed record ControllerAsyncSourceSubject(Guid Mvid,int KickoffToken,int MoveNextToken,
    ControllerSourceSubject Source);

internal static class ControllerAsyncProfile
{
    internal static MethodInfo? MoveNext(MethodInfo kickoff,MetadataReader pdb)
    {
        if(kickoff.IsStatic||!kickoff.IsPublic||kickoff.IsGenericMethod||kickoff.DeclaringType?.ContainsGenericParameters!=false||
            !typeof(ControllerBase).IsAssignableFrom(kickoff.DeclaringType)||kickoff.GetCustomAttribute<NonActionAttribute>()!=null||
            !kickoff.ReturnType.IsGenericType||kickoff.ReturnType.GetGenericTypeDefinition()!=typeof(Task<>))return null;
        var result=kickoff.ReturnType.GetGenericArguments()[0];
        if(!typeof(IActionResult).IsAssignableFrom(result))return null;
        var state=kickoff.GetCustomAttribute<AsyncStateMachineAttribute>()?.StateMachineType;
        if(state==null||state.Module!=kickoff.Module||state.DeclaringType!=kickoff.DeclaringType||
            state.ContainsGenericParameters||!state.IsValueType||!typeof(IAsyncStateMachine).IsAssignableFrom(state)||
            state.GetCustomAttribute<CompilerGeneratedAttribute>()==null)return null;
        var methods=state.GetMethods(BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance|BindingFlags.DeclaredOnly)
            .Where(m=>m.Name==nameof(IAsyncStateMachine.MoveNext)&&m.ReturnType==typeof(void)&&m.GetParameters().Length==0).ToArray();
        var builder=typeof(AsyncTaskMethodBuilder<>).MakeGenericType(result);
        if(methods.Length!=1||state.GetFields(BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance)
            .Count(f=>f.FieldType==builder)!=1)return null;
        var move=methods[0];
        var handle=(MethodDefinitionHandle)MetadataTokens.Handle(move.MetadataToken);
        var linked=pdb.GetMethodDebugInformation(handle).GetStateMachineKickoffMethod();
        // An attribute, generated-looking type name or identical source path
        // cannot replace the compiler's exact portable-PDB kickoff link.
        return !linked.IsNil&&MetadataTokens.GetToken(linked)==kickoff.MetadataToken?move:null;
    }
}
