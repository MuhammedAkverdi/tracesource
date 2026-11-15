CREATE PROCEDURE sp_ArchiveData AS BEGIN
  INSERT INTO ReportingArchiveStaging (StagingDate) VALUES (GETDATE());
END