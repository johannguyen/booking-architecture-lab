USE BookingLab;
GO
-- Materialize each bounded change-tracking window once on the writer's SQL session.
-- Resuming a failed writer rebuilds the remaining IDs after its durable checkpoint.
CREATE OR ALTER PROCEDURE booking.ListingIndexPrepareWindow
 @after int,@since bigint,@until bigint
WITH EXECUTE AS OWNER
AS
BEGIN
 SET NOCOUNT ON;
 IF @after<0 OR @since IS NULL OR @until IS NULL OR @until<@since OR OBJECT_ID('tempdb..#BookingListingPending') IS NULL
  THROW 51520,'Invalid listing index window.',1;
 IF @since<CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.Room')) OR
    @since<CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.Rating')) OR
    @since<CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.City')) OR
    @since<CHANGE_TRACKING_MIN_VALID_VERSION(OBJECT_ID('booking.Country'))
  THROW 51521,'Listing index watermark expired; rebuild the index projection.',1;
 INSERT #BookingListingPending(Id)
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
    WHERE n.SYS_CHANGE_VERSION<=@until;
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
  IF OBJECT_ID('tempdb..#BookingListingPending') IS NOT NULL
   INSERT #page SELECT TOP(@take) Id FROM #BookingListingPending WHERE Id>@after ORDER BY Id;
  ELSE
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
