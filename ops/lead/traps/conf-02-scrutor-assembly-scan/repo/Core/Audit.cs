namespace Core;
public interface IAuditSink { void Record(); }
public class LocalAuditSink : IAuditSink { public void Record() {} }