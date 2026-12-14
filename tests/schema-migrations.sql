SET NOCOUNT ON;
IF (SELECT COUNT(*) FROM dbo.BookingSchemaMigration
    WHERE Version IN('01','02','03','04','05','08','09'))<>7
 THROW 51453,'Expected all seven Booking schema migrations in the journal.',1;
IF (SELECT COUNT(*) FROM booking.CatalogSeed WHERE SeedName IN('base-v1','expanded-demo-v1'))<>2
 THROW 51454,'Expected both independent catalog seeds.',1;
SELECT Version,FileName,Digest,AppliedAt FROM dbo.BookingSchemaMigration ORDER BY Version;
SELECT SeedName,AppliedAt FROM booking.CatalogSeed ORDER BY SeedName;
