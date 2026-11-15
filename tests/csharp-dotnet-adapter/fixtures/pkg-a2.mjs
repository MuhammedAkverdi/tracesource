import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export const hash = (bytes, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding);
export function put(root, path, bytes) { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), bytes); }
export function zip(files) {
  const locals = [], central = []; let offset = 0;
  for (const [name, bytes] of files) {
    const text = Buffer.from(name), header = Buffer.alloc(30), entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(text.length, 26);
    entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(bytes.length, 20); entry.writeUInt32LE(bytes.length, 24); entry.writeUInt16LE(text.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(header, text, bytes); central.push(entry, text); offset += header.length + text.length + bytes.length;
  }
  const directory = Buffer.concat(central), footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50); footer.writeUInt16LE(files.length, 8); footer.writeUInt16LE(files.length, 10);
  footer.writeUInt32LE(directory.length, 12); footer.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, footer]);
}
const evidence = JSON.parse(readFileSync(new URL('./pkg-b1-versioned.json', import.meta.url)));
export const dlls = evidence.packages.map(pkg => {
  const dll = Buffer.from(pkg.bytes, 'base64');
  if (hash(dll) !== pkg.sha256) throw Error('B1_SYNTHETIC_FIXTURE_HASH_MISMATCH');
  return dll;
});
export const caller = 'namespace Demo { public class Target { public static void Save(int value) {} public static void Save(string value) {} } public class Caller { public void Run() { Target.Save(Versioned.Token.Value()); } } }';
export function fixture(roots) {
  const root = mkdtempSync(join(tmpdir(), 'trace-pkg-a2-')); roots.push(root);
  const project = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Trace.Test" Version="1.0.0" /></ItemGroup></Project>';
  const asset = 'ref/net9.0/VersionedPackage.dll', pkg = join(root, 'packages/trace.test/1.0.0');
  const archive = zip([['Trace.Test.nuspec', Buffer.from('<package><metadata><id>Trace.Test</id><version>1.0.0</version></metadata></package>')], [asset, dlls[0]], ['ref/net8.0/VersionedPackage.dll', dlls[1]], ['lib/net9.0/VersionedPackage.dll', dlls[1]]]);
  const sha512 = hash(archive, 'sha512', 'base64'), base = join(pkg, 'trace.test.1.0.0.nupkg');
  put(root, 'App.csproj', project); put(root, 'App.cs', caller);
  put(pkg, 'trace.test.1.0.0.nupkg', archive); put(pkg, 'trace.test.1.0.0.nupkg.sha512', sha512);
  put(pkg, '.nupkg.metadata', JSON.stringify({ version: 2, contentHash: sha512 }));
  put(pkg, asset, dlls[0]); put(pkg, 'ref/net8.0/VersionedPackage.dll', dlls[1]); put(pkg, 'lib/net9.0/VersionedPackage.dll', dlls[1]);
  const assets = { version: 3, targets: { 'net9.0': { 'Trace.Test/1.0.0': { type: 'package', compile: { [asset]: {} } } } },
    libraries: { 'Trace.Test/1.0.0': { type: 'package', path: 'trace.test/1.0.0', sha512, files: [asset, 'ref/net8.0/VersionedPackage.dll', 'lib/net9.0/VersionedPackage.dll'] } },
    packageFolders: { [join(root, 'packages')]: {} }, project: { restore: { projectPath: join(root, 'App.csproj'), projectStyle: 'PackageReference',
      originalTargetFrameworks: ['net9.0'], frameworks: { 'net9.0': { projectReferences: {} } } },
      frameworks: { 'net9.0': { dependencies: { 'Trace.Test': { target: 'Package', version: '[1.0.0, )' } } } } } };
  const projects = new Map([['App.csproj', Buffer.from(project)]]);
  const f = { root, project, asset, pkg, base, assets, projects,
    setProject(text) { put(root, 'App.csproj', text); projects.set('App.csproj', Buffer.from(text)); },
    save() { put(root, 'obj/project.assets.json', JSON.stringify(assets)); },
    context() { return { repositoryRootIdentity: root, git: { commitHash: 'a'.repeat(40), isClean: true },
      configuration: { sourceFiles: ['App.cs'], projectFiles: ['App.csproj'] }, readSource: async file => readFileSync(join(root, file)) }; } };
  f.save(); return f;
}
