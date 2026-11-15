export function mapperFixture({ registration = 'instance', tfm = 'net6.0' } = {}) {
  return new Map([
    ['Api/Api.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><PackageReference Include="AutoMapper" Version="12.0.1"/>${registration === 'scan' ? '<PackageReference Include="AutoMapper.Extensions.Microsoft.DependencyInjection" Version="12.0.1"/>' : ''}<PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="6.0.0"/></ItemGroup></Project>`],
    ['Api/Program.cs', `using Api; using AutoMapper; using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddDbContext<LedgerDb>(o => o.UseSqlite("Data Source=:memory:"));
builder.Services.AddScoped<RecordRepository>(); builder.Services.AddScoped<RecordService>();
${registration === 'scan' ? 'builder.Services.AddAutoMapper(typeof(RecordProfile));' : 'builder.Services.AddSingleton<IMapper>(new MapperConfiguration(c => c.AddProfile<RecordProfile>()).CreateMapper());'}
if (builder.Environment.IsDevelopment()) builder.Services.AddScoped<IReview, ReviewA>(); else builder.Services.AddScoped<IReview, ReviewB>();
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/Application.cs', `using AutoMapper; using AutoMapper.QueryableExtensions; using Microsoft.EntityFrameworkCore;
namespace Api;
public class RecordProfile : Profile { public RecordProfile() { CreateMap<Record, RecordDto>(); CreateMap<RecordDto, Record>(); } }
public class Record { public int Id { get; set; } public string Status { get; set; } = ""; }
public class RecordDto { public int Id { get; set; } public string Status { get; set; } = ""; }
public class RecordService {
 private readonly RecordRepository _repo; private readonly LedgerDb _db; private readonly IMapper _mapper;
 public RecordService(RecordRepository repo, LedgerDb db, IMapper mapper) { _repo = repo; _db = db; _mapper = mapper; }
 public async Task<RecordDto?> Detail(int id, CancellationToken ct) { var record = await _repo.Detail(id, ct); return record == null ? null : _mapper.Map<RecordDto>(record); }
 public async Task<List<RecordDto>> History(CancellationToken ct) => await _db.Records.Where(x => x.Status == "Closed").OrderBy(x => x.Id).ProjectTo<RecordDto>(_mapper.ConfigurationProvider).ToListAsync(ct);
}
public class RecordRepository { private readonly LedgerDb _db; public RecordRepository(LedgerDb db) { _db = db; } public async Task<Record?> Detail(int id, CancellationToken ct) => await _db.Records.FirstOrDefaultAsync(x => x.Id == id, ct); }
public interface IReview { int Read(); } public class ReviewA : IReview { public int Read() => 1; } public class ReviewB : IReview { public int Read() => 2; }`],
    ['Api/LedgerDb.cs', `using Microsoft.EntityFrameworkCore; namespace Api;
public class LedgerDb : DbContext { public LedgerDb(DbContextOptions<LedgerDb> options) : base(options) {} public DbSet<Record> Records { get; set; } = null!;
protected override void OnModelCreating(ModelBuilder b) { b.Entity<Record>().ToTable("Records"); } }`],
    ['Api/RecordsController.cs', `using Microsoft.AspNetCore.Mvc; namespace Api;
[ApiController] [Route("api/records")] public class RecordsController : ControllerBase {
 private readonly RecordService _service; public RecordsController(RecordService service) { _service = service; }
 [HttpGet("{id:int}")] public async Task<object?> Detail(int id, CancellationToken ct) => await _service.Detail(id, ct);
 [HttpGet("history")] public async Task<object> History(CancellationToken ct) => await _service.History(ct);
}
[ApiController] [Route("api/review")] public class ReviewController : ControllerBase { private readonly IReview _service; public ReviewController(IReview service) { _service = service; } [HttpGet] public int Read() => _service.Read(); }`],
  ]);
}
export const detailInput = { id: 'R52-detail', page: '/api/records/{id:int}', selector: 'GET /api/records/{id:int}', interaction: 'http' };
export const historyInput = { id: 'R52-history', page: '/api/records/history', selector: 'GET /api/records/history', interaction: 'http' };
export function extensionMapperFixture() {
  const s = mapperFixture(), program = s.get('Api/Program.cs'), start = program.indexOf('builder.Services.AddDbContext'), end = program.indexOf('var app =');
  s.set('Api/Program.cs', program.slice(0, start) + 'builder.Services.AddLedgerCore();\n' + program.slice(end));
  s.set('Api/Registration.cs', 'using Api; using AutoMapper; using Microsoft.EntityFrameworkCore; using Microsoft.Extensions.DependencyInjection; public static class Registration { public static IServiceCollection AddLedgerCore(this IServiceCollection services) { ' +
    program.slice(start, end).replaceAll('builder.Services', 'services').replaceAll('builder.Environment.IsDevelopment()', 'Environment.GetEnvironmentVariable("SYNTHETIC_MODE") == "deferred"') + 'return services; } }');
  return s;
}
export function enterpriseMapperFixture() {
  const s = extensionMapperFixture();
  for (const file of ['Application.cs', 'LedgerDb.cs', 'Registration.cs']) {
    s.set('Domain/' + file, s.get('Api/' + file).replaceAll('namespace Api;', 'namespace Domain;').replaceAll('using Api;', 'using Domain;'));
    s.delete('Api/' + file);
  }
  s.set('Domain/Domain.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net6.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App"/><PackageReference Include="AutoMapper" Version="12.0.1"/><PackageReference Include="MediatR" Version="12.2.0"/><PackageReference Include="FluentValidation.DependencyInjectionExtensions" Version="11.7.1"/><PackageReference Include="Microsoft.EntityFrameworkCore.Sqlite" Version="6.0.0"/></ItemGroup></Project>');
  s.set('Api/Api.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net6.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><ProjectReference Include="../Domain/Domain.csproj"/><PackageReference Include="Asp.Versioning.Mvc" Version="6.4.1"/></ItemGroup></Project>');
  s.set('Api/Program.cs', s.get('Api/Program.cs').replace('using Api;', 'using Domain; using Asp.Versioning;').replace('builder.Services.AddLedgerCore();', 'builder.Services.AddApiVersioning(o => { o.DefaultApiVersion = new ApiVersion(1,0); o.ApiVersionReader = new UrlSegmentApiVersionReader(); }).AddMvc(); builder.Services.AddLedgerCore();'));
  s.set('Api/RecordsController.cs', 'using Domain; using Asp.Versioning; ' + s.get('Api/RecordsController.cs').replace('[Route("api/records")]', '[ApiVersion("1.0")] [Route("api/v{version:apiVersion}/records")]'));
  s.set('Domain/Registration.cs', 'using MediatR; using FluentValidation; ' + s.get('Domain/Registration.cs').replace('return services;', 'services.AddMediatR(c => c.RegisterServicesFromAssemblyContaining<ListQuery>()); services.AddValidatorsFromAssemblyContaining<SaveValidator>(); return services;'));
  s.set('Domain/Validation.cs', 'using FluentValidation; using MediatR; namespace Domain; public record ListQuery : IRequest<List<RecordDto>>; public class SaveValidator : AbstractValidator<RecordDto> { public SaveValidator() { RuleFor(x => x.Status).NotEmpty(); } }');
  return s;
}
