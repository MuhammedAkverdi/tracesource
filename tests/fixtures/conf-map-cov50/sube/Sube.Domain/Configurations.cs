using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
namespace Sube.Domain;
public class RecordConfiguration : IEntityTypeConfiguration<KumbaraOrder>
{
    public void Configure(EntityTypeBuilder<KumbaraOrder> builder)
    {
        builder.ToTable("KumbaraEmirleri");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Reference).HasMaxLength(80).IsRequired();
        builder.HasMany(x => x.Entries).WithOne().HasForeignKey(x => x.KumbaraOrderId);
    }
}
public class GiseEntryConfiguration : IEntityTypeConfiguration<GiseEntry>
{
    public void Configure(EntityTypeBuilder<GiseEntry> builder)
    {
        builder.ToTable("SubeGiseEntries");
        builder.HasKey(x => x.Id);
        builder.HasOne(x => x.Code).WithMany().HasForeignKey(x => x.GiseCodeId);
    }
}
public class GiseCodeConfiguration : IEntityTypeConfiguration<GiseCode>
{
    public void Configure(EntityTypeBuilder<GiseCode> builder)
    {
        builder.ToTable("SubeGiseCodes");
        builder.HasKey(x => x.Id);
    }
}
