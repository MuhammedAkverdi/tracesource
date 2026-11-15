CREATE PROCEDURE sp_ArchiveData AS BEGIN
  INSERT INTO CoreArchiveRecords (ProcessedDate) VALUES (GETDATE());
END