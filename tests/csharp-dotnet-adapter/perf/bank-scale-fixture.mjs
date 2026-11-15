// V12.3: deterministic synthetic bank-shaped C# workload.
//
// Shape of the real bank run (counts only, no customer data): 27 projects, ~2910
// C# files, ~57 MB of source. Every business domain follows the layered pattern
// Controller -> IService -> IRepository / IRepository<TEntity> with constructor
// injection, a generic Repository<T>, exact DI registrations and [Table] entities.
// Content is generated from indices only.

const GROUPS = 8;
const WEB_PROJECTS = 3;

function entityFile(ns, i) {
  const props = [];
  for (let p = 0; p < 24; p++) {
    props.push(`        /// <summary>Column ${p} of entity ${i}.</summary>\n        public ${p % 3 === 0 ? 'int' : p % 3 === 1 ? 'string' : 'decimal'} Field${p} { get; set; }`);
  }
  return `using System;
using System.ComponentModel.DataAnnotations.Schema;
namespace ${ns}
{
    [Table("T_DOMAIN_${i}", Schema = "dbo")]
    public class Entity${i}
    {
        public int Id { get; set; }
${props.join('\n')}
    }
}
`;
}

function dtoFile(ns, i) {
  const props = [];
  for (let p = 0; p < 24; p++) props.push(`        public string Value${p} { get; set; }`);
  return `namespace ${ns}
{
    public class Entity${i}Dto
    {
        public int Id { get; set; }
${props.join('\n')}
        public static Entity${i}Dto Empty() { return new Entity${i}Dto(); }
    }
}
`;
}

function repositoryInterface(ns, entNs, i, methods) {
  const lines = [];
  for (let k = 0; k < methods; k++) lines.push(`        System.Collections.Generic.List<${entNs}.Entity${i}> Find${k}(string filter, int page);`);
  return `namespace ${ns}
{
    public interface IDomain${i}Repository
    {
${lines.join('\n')}
    }
}
`;
}

function repositoryClass(ns, coreNs, entNs, i, methods) {
  const lines = [];
  for (let k = 0; k < methods; k++) {
    lines.push(`        /// <summary>Loads page ${k} for domain ${i}.</summary>
        public System.Collections.Generic.List<${entNs}.Entity${i}> Find${k}(string filter, int page)
        {
            var result = new System.Collections.Generic.List<${entNs}.Entity${i}>();
            var all = Items();
            int start = page * ${10 + (k % 5)};
            for (int index = start; index < all.Count && result.Count < ${20 + k}; index++)
            {
                if (filter == null || filter.Length == ${k % 7}) result.Add(all[index]);
            }
            return result;
        }`);
  }
  return `namespace ${ns}
{
    public class Domain${i}Repository : ${coreNs}.Repository<${entNs}.Entity${i}>, IDomain${i}Repository
    {
${lines.join('\n')}
    }
}
`;
}

function coreRepository(ns) {
  return `namespace ${ns}
{
    public interface IRepository<T> where T : class
    {
        T GetById(int id);
        System.Collections.Generic.List<T> Items();
        void Save(T item);
    }

    public class Repository<T> : IRepository<T> where T : class
    {
        private readonly System.Collections.Generic.List<T> _items = new System.Collections.Generic.List<T>();
        public T GetById(int id) { return id >= 0 && id < _items.Count ? _items[id] : null; }
        public System.Collections.Generic.List<T> Items() { return _items; }
        public void Save(T item) { if (item != null) _items.Add(item); }
    }
}
`;
}

function serviceInterface(ns, entNs, i, methods) {
  const lines = [];
  for (let k = 0; k < methods; k++) lines.push(`        System.Collections.Generic.List<${entNs}.Entity${i}Dto> Operation${k}(int id, string filter);`);
  return `namespace ${ns}
{
    public interface IDomain${i}Service
    {
${lines.join('\n')}
    }
}
`;
}

function serviceClass(ns, dataNs, coreNs, entNs, i, methods) {
  const lines = [];
  for (let k = 0; k < methods; k++) {
    lines.push(`        /// <summary>
        /// Business operation ${k} for domain ${i}: loads, validates, maps and totals the page.
        /// </summary>
        public System.Collections.Generic.List<${entNs}.Entity${i}Dto> Operation${k}(int id, string filter)
        {
            var result = new System.Collections.Generic.List<${entNs}.Entity${i}Dto>();
            var items = _repository.Find${k % methods}(filter, id);
            var single = _generic.GetById(id);
            if (!_validator.IsValid(single, ${k})) return result;
            foreach (var item in items)
            {
                var mapped = Map(item);
                if (mapped != null && mapped.Id >= ${k}) result.Add(mapped);
            }
            int total = result.Count + id * ${k + 1};
            Audit("Operation${k}", total, filter ?? string.Empty);
            if (total > ${100 + k}) _generic.Save(single);
            return result;
        }`);
  }
  return `namespace ${ns}
{
    public class Domain${i}Service : IDomain${i}Service
    {
        private readonly ${dataNs}.IDomain${i}Repository _repository;
        private readonly ${coreNs}.IRepository<${entNs}.Entity${i}> _generic;
        private readonly Domain${i}Validator _validator;

        public Domain${i}Service(${dataNs}.IDomain${i}Repository repository, ${coreNs}.IRepository<${entNs}.Entity${i}> generic)
        {
            _repository = repository;
            _generic = generic;
            _validator = new Domain${i}Validator();
        }

        private ${entNs}.Entity${i}Dto Map(${entNs}.Entity${i} item)
        {
            if (item == null) return null;
            var dto = new ${entNs}.Entity${i}Dto();
            dto.Id = item.Id;
            dto.Value1 = item.Field1;
            dto.Value4 = item.Field4;
            return dto;
        }

        private void Audit(string operation, int total, string filter)
        {
            var line = string.Concat(operation, ":", total.ToString(), ":", filter.Trim());
            if (line.Length > 4096) throw new System.InvalidOperationException(line.Substring(0, 16));
        }

${lines.join('\n\n')}
    }
}
`;
}

function validatorClass(ns, entNs, i) {
  const rules = [];
  for (let r = 0; r < 16; r++) {
    rules.push(`        private static bool Rule${r}(${entNs}.Entity${i} item) { return item.Id % ${r + 2} != ${r % 3} || item.Field${r} != null; }`);
  }
  return `namespace ${ns}
{
    public class Domain${i}Validator
    {
        public bool IsValid(${entNs}.Entity${i} item, int level)
        {
            if (item == null) return false;
            bool ok = true;
${Array.from({ length: 16 }, (_, r) => `            if (level >= ${r}) ok = ok && Rule${r}(item);`).join('\n')}
            return ok;
        }

${rules.join('\n')}
    }
}
`;
}

function controllerClass(ns, appNs, entNs, i, methods) {
  const lines = [];
  for (let k = 0; k < methods; k++) {
    lines.push(`        /// <summary>GET operation ${k} of domain ${i}.</summary>
        [HttpGet("op${k}/{id}")]
        public IActionResult Operation${k}(int id, string filter)
        {
            if (id < 0) return BadRequest();
            var rows = _service.Operation${k}(id, filter);
            return Ok(rows);
        }`);
  }
  return `using Microsoft.AspNetCore.Mvc;
namespace ${ns}
{
    [ApiController]
    [Route("api/domain${i}")]
    public class Domain${i}Controller : ControllerBase
    {
        private readonly ${appNs}.IDomain${i}Service _service;

        public Domain${i}Controller(${appNs}.IDomain${i}Service service)
        {
            _service = service;
        }

${lines.join('\n\n')}
    }
}
`;
}

function registrationFile(ns, domains) {
  const lines = [];
  for (const d of domains) {
    lines.push(`            services.AddScoped<${d.appNs}.IDomain${d.i}Service, ${d.appNs}.Domain${d.i}Service>();`);
    lines.push(`            services.AddScoped<${d.dataNs}.IDomain${d.i}Repository, ${d.dataNs}.Domain${d.i}Repository>();`);
    lines.push(`            services.AddScoped<${d.coreNs}.IRepository<${d.entNs}.Entity${d.i}>, ${d.coreNs}.Repository<${d.entNs}.Entity${d.i}>>();`);
  }
  return `using Microsoft.Extensions.DependencyInjection;
namespace ${ns}
{
    public static class ServiceRegistration
    {
        public static IServiceCollection AddDomainServices(this IServiceCollection services)
        {
${lines.join('\n')}
            return services;
        }
    }
}
`;
}

function csproj(references) {
  const refs = [...new Set(references)].map(ref => `    <ProjectReference Include="${ref}" />`).join('\n');
  return `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net9.0</TargetFramework>
  </PropertyGroup>
${refs ? `  <ItemGroup>\n${refs}\n  </ItemGroup>\n` : ''}</Project>
`;
}

// scale 1.0 => 363 domains * 8 files + 4 shared = 2908 C# files, 27 projects.
export function generateBankScaleWorkload({ scale = 1, methods = 24 } = {}) {
  const domains = Math.max(GROUPS, Math.round(363 * scale));
  const files = new Map();
  const projects = [];
  const entities = g => `Entities${g}`;
  const data = g => `DataAccess${g}`;
  const app = g => `Application${g}`;
  const web = w => `Web${w}`;
  const coreNs = 'Bank.DataAccess0.Core';
  for (let g = 0; g < GROUPS; g++) {
    projects.push([entities(g), []]);
    projects.push([data(g), g === 0 ? [entities(g)] : [entities(g), data(0)]]);
    projects.push([app(g), [data(g), data(0), entities(g)]]);
  }
  for (let w = 0; w < WEB_PROJECTS; w++) {
    projects.push([web(w), [...Array.from({ length: GROUPS }, (_, g) => app(g)), ...Array.from({ length: GROUPS }, (_, g) => data(g)),
      ...Array.from({ length: GROUPS }, (_, g) => entities(g))]]);
  }
  for (const [name, refs] of projects) {
    files.set(`src/${name}/${name}.csproj`, csproj(refs.map(ref => `../${ref}/${ref}.csproj`)));
  }
  files.set(`src/${data(0)}/Core/Repository.cs`, coreRepository(coreNs));
  const perWeb = Array.from({ length: WEB_PROJECTS }, () => []);
  for (let i = 0; i < domains; i++) {
    const g = i % GROUPS;
    const w = i % WEB_PROJECTS;
    const entNs = `Bank.${entities(g)}.Domain${i}`;
    const dataNs = `Bank.${data(g)}.Domain${i}`;
    const appNs = `Bank.${app(g)}.Domain${i}`;
    const webNs = `Bank.${web(w)}.Controllers`;
    files.set(`src/${entities(g)}/Domain${i}/Entity${i}.cs`, entityFile(entNs, i));
    files.set(`src/${entities(g)}/Domain${i}/Entity${i}Dto.cs`, dtoFile(entNs, i));
    files.set(`src/${data(g)}/Domain${i}/IDomain${i}Repository.cs`, repositoryInterface(dataNs, entNs, i, methods));
    files.set(`src/${data(g)}/Domain${i}/Domain${i}Repository.cs`, repositoryClass(dataNs, coreNs, entNs, i, methods));
    files.set(`src/${app(g)}/Domain${i}/IDomain${i}Service.cs`, serviceInterface(appNs, entNs, i, methods));
    files.set(`src/${app(g)}/Domain${i}/Domain${i}Service.cs`, serviceClass(appNs, dataNs, coreNs, entNs, i, methods));
    files.set(`src/${app(g)}/Domain${i}/Domain${i}Validator.cs`, validatorClass(appNs, entNs, i));
    files.set(`src/${web(w)}/Controllers/Domain${i}Controller.cs`, controllerClass(webNs, appNs, entNs, i, methods));
    perWeb[w].push({ i, appNs, dataNs, coreNs, entNs });
  }
  for (let w = 0; w < WEB_PROJECTS; w++) {
    files.set(`src/${web(w)}/Startup/ServiceRegistration.cs`, registrationFile(`Bank.${web(w)}.Startup`, perWeb[w]));
  }
  const sorted = new Map([...files].sort(([a], [b]) => a.localeCompare(b, 'en')));
  const csharpFiles = [...sorted.keys()].filter(file => file.endsWith('.cs'));
  const projectFiles = [...sorted.keys()].filter(file => file.endsWith('.csproj'));
  const bytes = csharpFiles.reduce((sum, file) => sum + Buffer.byteLength(sorted.get(file), 'utf8'), 0);
  return { files: sorted, csharpFiles, projectFiles, domains, stats: { csharpFiles: csharpFiles.length, projects: projectFiles.length, sourceBytes: bytes } };
}
