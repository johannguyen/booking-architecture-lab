USE BookingLab;
GO
-- This dataset is a read projection, not the source of truth for reservation, availability or price.
IF NOT EXISTS(SELECT 1 FROM sys.change_tracking_databases WHERE database_id=DB_ID())
 ALTER DATABASE BookingLab SET CHANGE_TRACKING = ON (CHANGE_RETENTION = 14 DAYS, AUTO_CLEANUP = ON);
GO
IF NOT EXISTS(SELECT 1 FROM sys.change_tracking_tables WHERE object_id=OBJECT_ID('booking.Room'))
 ALTER TABLE booking.Room ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = OFF);
IF NOT EXISTS(SELECT 1 FROM sys.change_tracking_tables WHERE object_id=OBJECT_ID('booking.Rating'))
 ALTER TABLE booking.Rating ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = OFF);
IF NOT EXISTS(SELECT 1 FROM sys.change_tracking_tables WHERE object_id=OBJECT_ID('booking.City'))
 ALTER TABLE booking.City ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = OFF);
IF NOT EXISTS(SELECT 1 FROM sys.change_tracking_tables WHERE object_id=OBJECT_ID('booking.Country'))
 ALTER TABLE booking.Country ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = OFF);
GO
IF OBJECT_ID('booking.ListingIndexSource','U') IS NULL
BEGIN
 CREATE TABLE booking.ListingIndexSource(
  Singleton tinyint NOT NULL PRIMARY KEY CHECK(Singleton=1), SourceId uniqueidentifier NOT NULL);
 INSERT booking.ListingIndexSource(Singleton,SourceId) VALUES(1,NEWID());
END
GO
CREATE OR ALTER PROCEDURE booking.ListingIndexWatermark
WITH EXECUTE AS OWNER
AS
BEGIN
 SET NOCOUNT ON;
 SELECT SourceId,CHANGE_TRACKING_CURRENT_VERSION() AS CurrentVersion,
  cd.MinVersion,
  COALESCE((SELECT MAX(Id) FROM booking.Room),0) AS MaxId
 FROM booking.ListingIndexSource
 CROSS APPLY(SELECT MAX(v) AS MinVersion FROM(VALUES
  (CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.Room'))),
  (CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.Rating'))),
  (CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.City'))),
  (CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.Country')))) w(v)) cd
 WHERE Singleton=1;
END
GO
CREATE OR ALTER PROCEDURE booking.ListingIndexPage
 @after int,@take int,@since bigint=NULL,@until bigint=NULL,@maxId int=NULL
WITH EXECUTE AS OWNER
AS
BEGIN
 SET NOCOUNT ON;
 IF @after<0 OR @take IS NULL OR @take NOT BETWEEN 1 AND 1000 OR
   (@since IS NULL AND (@until IS NOT NULL OR @maxId IS NULL)) OR
   (@since IS NOT NULL AND (@until IS NULL OR @until<@since OR @maxId IS NOT NULL))
  THROW 51520,'Invalid listing index page.',1;
 CREATE TABLE #page(Id int NOT NULL PRIMARY KEY);
 IF @since IS NULL
  INSERT #page SELECT TOP(@take) Id FROM booking.Room
   WHERE Id>@after AND Id<=@maxId AND IsFixture=0 ORDER BY Id;
 ELSE
 BEGIN
  IF @since<CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.Room')) OR
     @since<CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.Rating')) OR
     @since<CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.City')) OR
     @since<CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.Country'))
   THROW 51521,'Listing index watermark expired; rebuild the index projection.',1;
  INSERT #page
   SELECT TOP(@take) Id FROM (
    SELECT Id FROM CHANGETABLE(CHANGES booking.Room,@since) r
    WHERE Id>@after AND r.SYS_CHANGE_VERSION<=@until
    UNION
    SELECT RoomId AS Id FROM CHANGETABLE(CHANGES booking.Rating,@since) g
    WHERE RoomId>@after AND g.SYS_CHANGE_VERSION<=@until
    UNION
    SELECT r.Id FROM CHANGETABLE(CHANGES booking.City,@since) c
    JOIN booking.Room r ON r.CityId=c.Id AND r.Id>@after AND r.IsFixture=0
    WHERE c.SYS_CHANGE_VERSION<=@until
    UNION
    SELECT r.Id FROM CHANGETABLE(CHANGES booking.Country,@since) n
    JOIN booking.City c ON c.CountryCode=n.Code
    JOIN booking.Room r ON r.CityId=c.Id AND r.Id>@after AND r.IsFixture=0
    WHERE n.SYS_CHANGE_VERSION<=@until
   ) changes
   ORDER BY Id;
 END;

 -- Includes scale samples but excludes private test fixtures. A NULL CityId is a tombstone.
 SELECT p.Id,r.CityId,c.CountryCode AS Country,r.PropertyType,r.Name,c.Name AS City,
  n.Name AS CountryName,r.Capacity,r.Price AS BasePrice,
  CONVERT(float,g.RatingSum)/NULLIF(g.ReviewCount,0) AS Rating,
  CONVERT(float,c.Latitude) AS Latitude,CONVERT(float,c.Longitude) AS Longitude
 FROM #page p
 LEFT JOIN booking.Room r ON r.Id=p.Id AND r.IsFixture=0
 LEFT JOIN booking.City c ON c.Id=r.CityId
 LEFT JOIN booking.Country n ON n.Code=c.CountryCode
 LEFT JOIN booking.Rating g ON g.RoomId=r.Id
 ORDER BY p.Id;
END
GO
