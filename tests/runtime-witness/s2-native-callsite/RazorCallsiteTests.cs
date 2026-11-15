using System.Collections.Immutable;
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using Microsoft.AspNetCore.Mvc.Razor;
using Trace.RuntimeWitness.CompilerFixture;
using Trace.RuntimeWitness.CompilerSpike;

internal static class RazorCallsiteTests
{
    private static readonly string[] Sources = [
        "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n<button>same</button>\n@(new Microsoft.AspNetCore.Html.HtmlString(\"<button>same</button>\"))\n@addTagHelper *, " + typeof(RazorCallsiteTests).Assembly.GetName().Name + "\n<compiler-identical></compiler-identical>\n@for(int i=0;i<3;i++){<b>same</b>}",
        "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<Trace.RuntimeWitness.CompilerFixture.AwaitModel>\n<b>before</b>@(await Model.Wait)<b>after</b>"
    ];
    internal static string Prepare(string directory)
    {
        var targets=new List<string>();
        for(int i=0;i<Sources.Length;i++) {
            var compiled=FixtureCompiler.Build(Sources[i], deterministicName:"NativeGeneratedFixture"+i);
            File.WriteAllBytes(Path.Combine(directory,"generated-page-"+i+".dll"),compiled.Image);
            var body=Body(compiled.Type);
            targets.Add(body.Module.ModuleVersionId.ToString("D")+":"+body.MetadataToken.ToString("x8"));
        }
        return string.Join(",",targets);
    }
    private static MethodInfo Body(Type page) => page.GetMethod("ExecuteAsync")!.GetCustomAttribute<AsyncStateMachineAttribute>()!
        .StateMachineType.GetMethod("MoveNext",BindingFlags.Instance|BindingFlags.NonPublic|BindingFlags.Public)!;
    private static CompiledPage Load(int index,string directory)
    {
        var compiled=FixtureCompiler.Build(Sources[index], deterministicName:"NativeGeneratedFixture"+index);
        SourceArtifactBinding? binding=null;
        try {
            binding=compiled.BuildOutput!.LoadPinned(Path.Combine(directory,"generated-page-"+index+".dll"));
            var assembly=binding.Assembly;
            var type=assembly.GetTypes().Single(t=>!t.IsAbstract && typeof(RazorPage).IsAssignableFrom(t));
            return compiled with {Assembly=assembly,Type=type,Binding=binding};
        } catch { binding?.Dispose(); throw; }
    }
    internal static async Task Run(string native,string directory,string mode,Action<bool,string> check)
    {
        NativeEmitterCallsite.Enable(native);
        var compiled=Load(0,directory);
        using var sourceBinding=compiled.Binding!;
        EmitterRuntime.Reset(); compiled.Register();
        check(!EmitterRuntime.Read().Fault,"RAZOR_LOADED_IL_WRAPPER_MANIFEST_"+NativeEmitterCallsite.LastRejection);
        var page=compiled.Create(); var sink=page.Output;
        var render=FinalOutputSubtree.Begin(page,compiled.Sites);
        if(mode=="razor-unload") {
            var unloaded=UnloadProbe(compiled.Image);
            for(int i=0;i<8 && unloaded.IsAlive;i++) { GC.Collect(); GC.WaitForPendingFinalizers(); GC.Collect(); }
            check(!unloaded.IsAlive && Program.ReadNativeFault()==7,"RAZOR_ACTUAL_MODULE_UNLOAD_STOPS_NATIVE_EPOCH");
            await page.ExecuteAsync(); render.Dispose();
            check(EmitterRuntime.Read().Fault && render.Read().Fault && render.Read().Ranges.Length==0,"RAZOR_MODULE_UNLOAD_NO_SOURCE_RANGES");
            check(sink.ToString()!.Contains("<button>same</button>"),"RAZOR_MODULE_UNLOAD_PRESERVES_OUTPUT");
            return;
        }
        await page.ExecuteAsync(); render.Dispose();
        bool supported=mode is "razor" or "razor-fresh";
        var observation=EmitterRuntime.Read(); var ranges=render.Read();
        if(!supported) {
            check(observation.Fault && observation.Occurrences.Length==0 && ranges.Fault && ranges.Ranges.Length==0,"RAZOR_UNSUPPORTED_NATIVE_MAP_NO_SOURCE_RANGES");
            check(sink.ToString()!.Contains("<button>same</button>") && sink.ToString()!.EndsWith("<b>same</b><b>same</b><b>same</b>"),"RAZOR_UNSUPPORTED_PRESERVES_ACTUAL_OUTPUT");
            return;
        }
        check(!observation.Fault && observation.Occurrences.Length>=compiled.Sites.Length,"RAZOR_ACTUAL_GENERATED_NATIVE_CALLS_"+NativeEmitterCallsite.LastRejection+
            "_IL_"+NativeEmitterCallsite.LastNativeOffset+"_OP_"+NativeEmitterCallsite.LastNativeOperation+"_EXPECTED_"+string.Join("_",NativeEmitterCallsite.LastExpectedOffsets));
        check(!ranges.Fault && ranges.Closed && ranges.Ranges.Sum(r=>r.Length)==sink.ToString()!.Length,"RAZOR_NATIVE_MATCH_FINAL_WRITER_COVERAGE");
        check(ranges.Ranges.Any(r=>r.Kind==SourceEmitterKind.Literal) && ranges.Ranges.Any(r=>r.Kind==SourceEmitterKind.Expression) &&
            ranges.Ranges.Any(r=>r.Kind==SourceEmitterKind.TagHelper),"RAZOR_LITERAL_RAW_HELPER_NATIVE_CALLS_SEPARATE");
        check(sourceBinding.TryDescribe(compiled.Type,out var compiledView) && compiledView!.Mvid==compiled.Type.Module.ModuleVersionId &&
            compiledView.Identifier=="/Views/CompilerFixture.cshtml", "RAZOR_NATIVE_BOUND_COMPILED_VIEW_CHECKSUM_METADATA");
        var helperRows=RazorHelperLineage.Read();
        check(helperRows.Length==1 && helperRows[0] is {Closed:true,Fault:false} && helperRows[0].CompiledView==compiledView &&
            helperRows[0].Executions.Length==1 && helperRows[0].Executions.All(e=>e.InitCompleted && e.Completed),
            "RAZOR_NATIVE_HELPER_SET_BOUND_TO_COMPILED_VIEW");
        var joined = EmitterRuntime.Read().Occurrences.Select(o => EmitterSubtreeWitness.Read(render, o.Id)).ToArray();
        check(joined.All(j => j.Observation is {State:"OBSERVED",HelperSetState:"COMPLETE",ProductCapability:"DISABLED"}) &&
            joined.Sum(j => j.Observation!.Ranges.Sum(r => r.Length)) == sink.ToString()!.Length,
            "RAZOR_NATIVE_ACTUAL_SOURCE_HELPER_FINAL_RANGE_JOIN");
        check(helperRows[0].Executions[0].Type == new HelperTypeSubject(typeof(CompilerIdenticalHelper).Module.ModuleVersionId,
            typeof(CompilerIdenticalHelper).MetadataToken), "RAZOR_NATIVE_ACTUAL_HELPER_INSTANCE_TYPE_SUBJECT");
        check(helperRows[0].Executions[0].OutputDelta.Complete &&
            helperRows[0].Executions[0].OutputDelta.ChangedSlots.HasFlag(HelperOutputSlots.Content),
            "RAZOR_NATIVE_HELPER_IMMUTABLE_OUTPUT_BOUNDARY_CHANGED_CONTENT");
        check(joined.Where(j => !j.Observation!.Executions.IsEmpty).All(j =>
            j.Observation!.MutationCoverage == "IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY"),
            "RAZOR_NATIVE_HELPER_OUTPUT_COMPARISON_NOT_FULL_MUTATION_CERTIFICATE");
        EmitterRuntime.Reset(); compiled.Register();
        var utf8Page=compiled.Create(); using var utf8Sink=new OwnedUtf8Output(); utf8Page.ViewContext.Writer=utf8Sink;
        var utf8Render=FinalOutputSubtree.Begin(utf8Page,compiled.Sites);
        await utf8Page.ExecuteAsync(); utf8Render.Dispose();
        var utf8Joined=EmitterRuntime.Read().Occurrences.Select(o=>EmitterSubtreeWitness.Read(utf8Render,o.Id)).ToArray();
        check(!utf8Render.Read().Fault && utf8Sink.CopyBytes().SequenceEqual(System.Text.Encoding.UTF8.GetBytes(sink.ToString()!)),
            "RAZOR_NATIVE_OWNED_UTF8_BASELINE_EXACT");
        check(utf8Joined.All(j=>j.Observation is {State:"OBSERVED",ProductCapability:"DISABLED",SinkProfile:"OWNED_UTF8_ENCODER"}) &&
            utf8Joined.Sum(j=>j.Observation!.ByteRanges.Sum(r=>r.Length))==utf8Sink.ByteLength,
            "RAZOR_NATIVE_SOURCE_HELPER_ACTUAL_ENCODER_BYTE_JOIN");
        utf8Sink.Write("late-alias");
        check(utf8Render.Read() is {Fault:true,ByteRanges.Length:0} &&
            utf8Joined.All(j=>EmitterSubtreeWitness.Read(utf8Render,j.Observation!.Occurrence).Observation==null),
            "RAZOR_NATIVE_UTF8_ALIAS_REVOKES_LIVE_BYTE_WITNESS");
        EmitterRuntime.Reset(); compiled.Register();
        var bufferPage=compiled.Create(); using var bufferSink=new OwnedViewBufferOutput(); bufferPage.ViewContext.Writer=bufferSink;
        var bufferRender=FinalOutputSubtree.Begin(bufferPage,compiled.Sites);
        await bufferPage.ExecuteAsync(); bufferSink.MovePending(); bufferRender.Dispose();
        var bufferJoined=EmitterRuntime.Read().Occurrences.Select(o=>EmitterSubtreeWitness.Read(bufferRender,o.Id)).ToArray();
        check(!bufferRender.Read().Fault && bufferSink.CopyBytes().SequenceEqual(System.Text.Encoding.UTF8.GetBytes(sink.ToString()!)),
            "RAZOR_NATIVE_ACTUAL_MVC_BUFFER_MOVE_BASELINE_EXACT");
        check(bufferJoined.All(j=>j.Observation is {State:"OBSERVED",ProductCapability:"DISABLED",SinkProfile:"OWNED_MVC_VIEW_BUFFER_UTF8"}) &&
            bufferJoined.Sum(j=>j.Observation!.ByteRanges.Sum(r=>r.Length))==bufferSink.ByteLength,
            "RAZOR_NATIVE_MVC_BUFFER_SOURCE_HELPER_BYTE_JOIN");
        bufferSink.Write("late-alias");
        check(bufferRender.Read() is {Fault:true,ByteRanges.Length:0} &&
            bufferJoined.All(j=>EmitterSubtreeWitness.Read(bufferRender,j.Observation!.Occurrence).Observation==null),
            "RAZOR_NATIVE_MVC_BUFFER_ALIAS_REVOKES_LIVE_WITNESS");
        // An application calls the genuine public marker with a registered,
        // genuine page/site and actually writes. The immediate caller differs.
        EmitterRuntime.Reset(); compiled.Register();
        page=compiled.Create(); sink=page.Output; render=FinalOutputSubtree.Begin(page,compiled.Sites);
        using(var forged=EmitterRuntime.Enter(1,page)) { page.Output.Write("fixture-marker"); forged.Complete(); }
        render.Dispose();
        check(EmitterRuntime.Read().Fault && EmitterRuntime.Read().Occurrences.Length==0 && render.Read().Fault && render.Read().Ranges.Length==0,"RAZOR_EXTERNAL_MARKER_NO_NATIVE_GENERATED_CALLER");
        check(sink.ToString()=="fixture-marker","RAZOR_REJECTED_MARKER_PRESERVES_OUTPUT");
        EmitterRuntime.Reset(); compiled.Register(); page=compiled.Create();
        await page.ExecuteAsync();
        check(!EmitterRuntime.Read().Fault && EmitterRuntime.Read().Occurrences.Length>0,"RAZOR_FRESH_AFTER_FORGED_MARKER");
        // Native caller/site authenticity alone cannot authenticate source-span
        // metadata. This internal fixture intentionally supplies another view
        // region: it still observes the same real native call, with no product
        // claim authority. Keep this counterexample before adding a G8 consumer.
        var aliasSites=compiled.Sites.Select(s=>s with {Spans=s.Spans.Select(span=>new Microsoft.AspNetCore.Razor.Language.SourceSpan(
            "/Views/UnprovenAlias.cshtml",span.AbsoluteIndex,span.LineIndex,span.CharacterIndex,span.Length)).ToImmutableArray()}).ToImmutableArray();
        var alias=compiled with {Sites=aliasSites,Binding=null}; EmitterRuntime.Reset(); alias.Register();
        var aliasPage=alias.Create(); var aliasRender=FinalOutputSubtree.Begin(aliasPage,alias.Sites);
        await aliasPage.ExecuteAsync(); aliasRender.Dispose();
        check(!EmitterRuntime.Read().Fault && !aliasRender.Read().Fault && aliasRender.Read().Ranges.All(r=>r.Regions.All(span=>span.FilePath=="/Views/UnprovenAlias.cshtml")),
            "NATIVE_CALLSITE_ALONE_IS_NOT_SOURCE_CLOSURE");
        check(EmitterSubtreeWitness.Read(aliasRender, EmitterRuntime.Read().Occurrences[0].Id).Observation == null,
            "RAZOR_NATIVE_UNBOUND_ALIAS_CANNOT_JOIN_SOURCE_WITNESS");
        await BoundSourceTests(compiled,directory,check);
        var asyncPage=Load(1,directory); EmitterRuntime.Reset(); asyncPage.Register();
        using var asyncBinding=asyncPage.Binding!;
        var first=new AwaitModel(); var second=new AwaitModel();
        var one=asyncPage.Create(first); var two=asyncPage.Create(second);
        var firstSink=one.Output; var secondSink=two.Output;
        var firstRender=FinalOutputSubtree.Begin(one,asyncPage.Sites); var secondRender=FinalOutputSubtree.Begin(two,asyncPage.Sites);
        var firstTask=one.ExecuteAsync(); await first.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        var secondTask=two.ExecuteAsync(); await second.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        second.Completion.SetResult("second"); await secondTask.WaitAsync(TimeSpan.FromSeconds(10)); secondRender.Dispose();
        check(!firstTask.IsCompleted && !firstRender.Read().Closed && !secondRender.Read().Fault,"RAZOR_NATIVE_ASYNC_REVERSE_NO_PAGE_MERGE");
        first.Completion.SetResult("first"); await firstTask.WaitAsync(TimeSpan.FromSeconds(10)); firstRender.Dispose();
        check(!EmitterRuntime.Read().Fault && EmitterRuntime.Read().Occurrences.All(o=>o.Closed && o.Completed),"RAZOR_NATIVE_ASYNC_CONTINUATIONS_MATCH");
        check(firstSink.ToString()=="<b>before</b>first<b>after</b>" && secondSink.ToString()=="<b>before</b>second<b>after</b>","RAZOR_NATIVE_ASYNC_INDEPENDENT_OUTPUT");
        check(!firstRender.Read().Fault && firstRender.Read().Ranges.All(r=>r.Page!=secondRender.Read().Ranges[0].Page),"RAZOR_NATIVE_ASYNC_DISTINCT_PAGE_RANGES");
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static WeakReference UnloadProbe(byte[] image)
    {
        var context=new AssemblyLoadContext(null,isCollectible:true);
        using var stream=new MemoryStream(image,writable:false);
        _=context.LoadFromStream(stream);
        var weak=new WeakReference(context); context.Unload(); return weak;
    }

    private static async Task BoundSourceTests(CompiledPage compiled,string directory,Action<bool,string> check)
    {
        // Source authority here is the fixture's own compiler snapshot, captured
        // before CompiledPage exposes mutable Image/source/manifest fields.
        var site=compiled.Sites[0]; var span=site.Spans[0];
        var mutations=new Dictionary<string,CompiledPage> {
            ["VIEW_ALIAS"]=compiled with {Sites=compiled.Sites.Select(s=>s with {Spans=s.Spans.Select(p=>new Microsoft.AspNetCore.Razor.Language.SourceSpan(
                "/Views/Alias.cshtml",p.AbsoluteIndex,p.LineIndex,p.CharacterIndex,p.Length)).ToImmutableArray()}).ToImmutableArray()},
            ["SOURCE"]=compiled with {Source=compiled.Source+"\n"},
            ["MALFORMED_SOURCE"]=compiled with {Source=compiled.Source+"\uD800"},
            ["KIND"]=compiled with {Sites=compiled.Sites.SetItem(0,site with {Kind=SourceEmitterKind.Expression})},
            ["OFFSET"]=compiled with {Sites=compiled.Sites.SetItem(0,site with {Spans=site.Spans.SetItem(0,new Microsoft.AspNetCore.Razor.Language.SourceSpan(
                span.FilePath,span.AbsoluteIndex+1,span.LineIndex,span.CharacterIndex,span.Length))})},
            ["MISSING_SITE"]=compiled with {Sites=compiled.Sites.RemoveAt(0)},
            ["FOREIGN_ASSEMBLY"]=compiled with {Assembly=FixtureCompiler.Build(compiled.Source).Assembly}
        };
        foreach(var (name,mutation) in mutations) {
            EmitterRuntime.Reset(); mutation.Register();
            var page=compiled.Create(); var sink=page.Output;
            var render=FinalOutputSubtree.Begin(page,mutation.Sites);
            await page.ExecuteAsync(); render.Dispose();
            check(EmitterRuntime.Read().Fault && EmitterRuntime.Read().Occurrences.Length==0 && render.Read().Fault && render.Read().Ranges.Length==0,
                "BOUND_SOURCE_"+name+"_NO_RANGES");
            check(sink.ToString()!.Contains("<button>same</button>"),"BOUND_SOURCE_"+name+"_PRESERVES_OUTPUT");
            EmitterRuntime.Reset(); compiled.Register(); page=compiled.Create();
            render=FinalOutputSubtree.Begin(page,compiled.Sites); await page.ExecuteAsync(); render.Dispose();
            check(!EmitterRuntime.Read().Fault && !render.Read().Fault && render.Read().Ranges.Length>0,"BOUND_SOURCE_"+name+"_FRESH_CLEAN");
        }
        string original=Path.Combine(directory,"generated-page-0.dll");
        string ownedPin=Path.Combine(directory,"owned-pin-check.dll"); File.WriteAllBytes(ownedPin,compiled.Image);
        using(var owned=compiled.BuildOutput!.LoadPinned(ownedPin)) {
            try { using var write=File.Open(ownedPin,FileMode.Open,FileAccess.Write,FileShare.ReadWrite); check(false,"BOUND_SOURCE_PE_PIN_DENIES_WRITE"); }
            catch(IOException) { check(true,"BOUND_SOURCE_PE_PIN_DENIES_WRITE"); }
            try { File.Delete(ownedPin); check(false,"BOUND_SOURCE_PE_PIN_DENIES_DELETE"); }
            catch(IOException) { check(true,"BOUND_SOURCE_PE_PIN_DENIES_DELETE"); }
        }
        using(var released=File.Open(ownedPin,FileMode.Open,FileAccess.Write,FileShare.None))
            check(released.CanWrite,"BOUND_SOURCE_OWNED_PIN_DISPOSE_RELEASES_FILE");
        try { FixtureCompiler.Build(compiled.Source+"\n@* \uD800 *@"); check(false,"BOUND_SOURCE_COMPILER_MALFORMED_UTF16_RET"); }
        catch(System.Text.EncoderFallbackException) { check(true,"BOUND_SOURCE_COMPILER_MALFORMED_UTF16_RET"); }
        compiled.Image[0]^=1;
        using(var immutable=compiled.BuildOutput!.LoadPinned(original))
            check(immutable.Matches(immutable.Assembly,compiled.Source,compiled.Sites),"BOUND_SOURCE_PRIVATE_PE_COPY_IMMUTABLE");
        compiled.Image[0]^=1;
        var changed=(byte[])compiled.Image.Clone(); changed[^1]^=1;
        Guid Mvid(byte[] pe) {
            using var stream=new MemoryStream(pe); using var reader=new PEReader(stream);
            var metadata=reader.GetMetadataReader(); return metadata.GetGuid(metadata.GetModuleDefinition().Mvid);
        }
        check(Mvid(changed)==Mvid(compiled.Image),"BOUND_SOURCE_PE_CHANGED_WITH_IDENTICAL_MVID");
        foreach(var (name,image) in new[]{("SAME_LENGTH",changed),("TRUNCATED",changed[..^1]),("APPENDED",changed.Concat(new byte[]{0}).ToArray())}) {
            string path=Path.Combine(directory,"changed-"+name+".dll"); File.WriteAllBytes(path,image);
            try { using var accepted=compiled.BuildOutput!.LoadPinned(path); check(false,"BOUND_SOURCE_PE_"+name+"_RET"); }
            catch(InvalidOperationException error) { check(error.Message=="SOURCE_ARTIFACT_REBUILD_MISMATCH","BOUND_SOURCE_PE_"+name+"_RET"); }
            using var released=File.Open(path,FileMode.Open,FileAccess.Write,FileShare.None);
            check(released.CanWrite,"BOUND_SOURCE_PE_"+name+"_RELEASED_ON_RET");
        }
        var fresh=Load(0,directory); EmitterRuntime.Reset(); fresh.Register();
        var freshPage=fresh.Create(); var freshSink=freshPage.Output;
        var freshRender=FinalOutputSubtree.Begin(freshPage,fresh.Sites); await freshPage.ExecuteAsync(); freshRender.Dispose();
        check(!freshRender.Read().Fault,"BOUND_SOURCE_FRESH_LOADED_RENDER");
        fresh.Binding!.Dispose(); fresh.Binding.Dispose();
        // Read final ranges BEFORE emitter state: lease revocation cannot depend
        // on a caller remembering to refresh an unrelated registry first.
        check(freshRender.Read().Fault && freshRender.Read().Ranges.Length==0,"BOUND_SOURCE_CLOSED_LEASE_REVOKES_FINAL_RANGES");
        check(EmitterRuntime.Read().Fault && EmitterRuntime.Read().Occurrences.Length==0,"BOUND_SOURCE_CLOSED_LEASE_REVOKES_OCCURRENCES");
        check(freshSink.ToString()!.Contains("<button>same</button>"),"BOUND_SOURCE_CLOSED_LEASE_PRESERVES_OUTPUT");
        EmitterRuntime.Reset(); fresh.Register(); check(EmitterRuntime.Read().Fault,"BOUND_SOURCE_STALE_LEASE_REREGISTRATION_RET");
        EmitterRuntime.Reset(); compiled.Register();
        check(!EmitterRuntime.Read().Fault,"BOUND_SOURCE_FRESH_AFTER_CLOSED_LEASE");
    }
}
