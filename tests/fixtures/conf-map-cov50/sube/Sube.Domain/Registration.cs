using AutoMapper;
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
namespace Sube.Domain;
public static class Registration
{
    public static IServiceCollection AddSubeCore(this IServiceCollection services)
    {
        services.AddDbContext<GiseDbContext>(o => o.UseSqlite("Data Source=:memory:"));
        services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
        services.AddScoped<IUnitOfWork, UnitOfWork>();
        services.AddScoped<GiseRepository>();
        services.AddScoped<GiseService>();
        services.AddMediatR(c => c.RegisterServicesFromAssemblyContaining<BrowseQuery>());
        services.AddSingleton<IMapper>(new MapperConfiguration(c => c.AddProfile<GiseProfile>()).CreateMapper());
        services.AddValidatorsFromAssemblyContaining<SaveValidator>();

        services.AddScoped<ProcedureService>();

        return services;
    }
}
