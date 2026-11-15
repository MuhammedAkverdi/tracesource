using Microsoft.EntityFrameworkCore;
using ObserveBank.Api.Data;

namespace ObserveBank.Api.Services;

public interface IBankLedgerService
{
    Task<object> GetAccountBalanceAsync(int accountId);
    Task<object> ExecuteTransferAsync(int fromAccountId, int toAccountId, decimal amount);
    Task<object> GetStatementWithLedgerAsync(int accountId);
    Task<object> RunConditionalAuditAsync(string mode, int accountId);
    Task<object> GetStaticReportAsync();
}

public sealed class BankLedgerService : IBankLedgerService
{
    private readonly BankDbContext _db;

    public BankLedgerService(BankDbContext db)
    {
        _db = db;
    }

    public async Task<object> GetAccountBalanceAsync(int accountId)
    {
        var account = await _db.Accounts
            .AsNoTracking()
            .FirstOrDefaultAsync(a => a.Id == accountId);

        if (account is null)
        {
            return new { found = false, accountId, balance = 0m };
        }

        return new
        {
            found = true,
            account.Id,
            account.CustomerNumber,
            account.AccountTitle,
            account.Balance,
            account.Currency
        };
    }

    public async Task<object> ExecuteTransferAsync(int fromAccountId, int toAccountId, decimal amount)
    {
        var from = await _db.Accounts.FirstAsync(a => a.Id == fromAccountId);
        var to = await _db.Accounts.FirstAsync(a => a.Id == toAccountId);

        from.Balance -= amount;
        to.Balance += amount;

        var entry = new TransferLedgerEntity
        {
            FromAccountId = fromAccountId,
            ToAccountId = toAccountId,
            Amount = amount,
            ReferenceCode = "TRX-" + Guid.NewGuid().ToString("N")[..8].ToUpperInvariant(),
            CreatedAtUtc = DateTime.UtcNow.ToString("O")
        };

        _db.TransferLedgers.Add(entry);
        await _db.SaveChangesAsync();

        return new
        {
            status = "COMPLETED",
            fromAccountId,
            toAccountId,
            amount,
            newSourceBalance = from.Balance,
            referenceCode = entry.ReferenceCode
        };
    }

    public async Task<object> GetStatementWithLedgerAsync(int accountId)
    {
        var rows = await (
            from account in _db.Accounts.AsNoTracking()
            join ledger in _db.TransferLedgers.AsNoTracking()
                on account.Id equals ledger.FromAccountId
            where account.Id == accountId
            orderby ledger.Id descending
            select new
            {
                account.Id,
                account.AccountTitle,
                account.Balance,
                ledger.ToAccountId,
                ledger.Amount,
                ledger.ReferenceCode
            }).ToListAsync();

        return new
        {
            accountId,
            entryCount = rows.Count,
            entries = rows
        };
    }

    public async Task<object> RunConditionalAuditAsync(string mode, int accountId)
    {
        // Koşullu dal: farklı girdide farklı tablo okunur/yazılır.
        // Gözlem yalnız bu çalıştırmada gerçekleşen dalı ("bu calistirmada gozlendi") kanıtlar.
        if (string.Equals(mode, "compliance", StringComparison.OrdinalIgnoreCase))
        {
            var account = await _db.Accounts
                .AsNoTracking()
                .FirstOrDefaultAsync(a => a.Id == accountId);

            var audit = new AuditEventEntity
            {
                AccountId = accountId,
                EventCode = "COMPLIANCE_VERIFY",
                Severity = account != null && account.Balance >= 1000m ? "PASS" : "REVIEW",
                RecordedAtUtc = DateTime.UtcNow.ToString("O")
            };

            _db.AuditEvents.Add(audit);
            await _db.SaveChangesAsync();

            return new
            {
                mode = "compliance",
                accountId,
                severity = audit.Severity,
                observedBranch = "COMPLIANCE_AUDIT_BRANCH"
            };
        }

        var transferCount = await _db.TransferLedgers
            .AsNoTracking()
            .CountAsync(t => t.FromAccountId == accountId);

        return new
        {
            mode = "ledger-only",
            accountId,
            transferCount,
            observedBranch = "LEDGER_SUMMARY_BRANCH"
        };
    }

    public async Task<object> GetStaticReportAsync()
    {
        var accounts = await _db.Accounts
            .AsNoTracking()
            .OrderBy(a => a.Id)
            .ToListAsync();

        return new { count = accounts.Count, accounts };
    }
}
