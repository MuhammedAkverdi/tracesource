// Exercise the production native matcher with explicit synthetic parser facts.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { compileWithDotnetSdk } from '../../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
let compiled;
export function matchLiteral(served) {
  if (!compiled) {
    const text = readFileSync(new URL('../../../pilot/browser/src/TraceBrowser/Trace/TemplateOrigin.cs', import.meta.url), 'utf8');
    const part = (start, end) => {
      const a = text.indexOf(start), b = text.indexOf(end, a);
      if (a < 0 || b < a) throw Error('NATIVE_EXTRACTION_BOUNDARY');
      return text.slice(a, b);
    };
    const prefix = text.slice(0, text.indexOf('/// <summary>One evaluated runtime node'));
    const records = part('internal sealed record TemplateOriginRecord(', '/// <summary>The A3 result');
    const node = part('    private sealed record Begin(', '    private readonly object _gate');
    const evaluator = part('    private TemplateOriginRecord EvaluateNode(', '    internal sealed record CandidateCounts');
    const matcher = part('    internal sealed record CandidateCounts', '    private static bool TryCount');
    const source = `using System; using System.IO; using System.Linq; using System.Collections.Generic; using System.Threading.Tasks;
${prefix}${records}
internal sealed class NativeFixture {
${node}
 private Begin? _begin=new(0,0,0,"RUNNING","OK",0,false,1);
 private bool M2Verified=>false;private string? M2Snapshot=>null;
 public TemplateOriginRecord Match(TemplateOriginSet set){
  var matcher=new CandidateMatcher(new string('0',64),set);
  var node=new Node(0,"button",true,true,true,false,false,false,false,1,"synthetic-parser-node");
  node.Attributes[matcher.NameMac("id")]=matcher.ValueMac(SHA256.HashData(Encoding.UTF8.GetBytes("a\\0id\\0plain")));
  return EvaluateNode(node,set,0,"first-generation",matcher);
 }
${evaluator}${matcher}}
internal class TraceSliceException(string message):Exception(message);
internal static class Js {
 public static JsonElement? Get(JsonElement value,string key)=>value.TryGetProperty(key,out var found)?found:null;
 public static string? AsString(JsonElement? value)=>value?.ValueKind==JsonValueKind.String?value.Value.GetString():null;
}
internal static class Program {
 static void Main(){
  using var d=JsonDocument.Parse(Console.In.ReadToEnd());
  var set=TemplateOriginSet.Parse(d.RootElement,d.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString());
  if(!set.IsReady)throw new InvalidOperationException(set.Reason);
  var r=new NativeFixture().Match(set);
  Console.Write(JsonSerializer.Serialize(new {r.Status,r.TemplateBinding,r.SourcePath,r.StartLine,r.LiteralCandidates,r.TransformCandidates}));
 }
}`;
    const scratch = mkdtempSync(join(tmpdir(), 'trace-native-literal-'));
    try {
      const path = join(scratch, 'NativeLiteral.cs'); writeFileSync(path, source);
      compiled = compileWithDotnetSdk(path);
    } finally { rmSync(scratch,{recursive:true,force:true}); }
  }
  const envelope = {schemaVersion:'trace.pilot.template-origins/1',state:'READY',setSha256:served.setSha256,set:JSON.parse(served.setJson)};
  return JSON.parse(execFileSync(compiled.executable, [], {windowsHide:true,encoding:'utf8',timeout:30000,stdio:['pipe','pipe','pipe'],input:JSON.stringify(envelope)}));
}
