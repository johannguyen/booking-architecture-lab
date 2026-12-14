USE BookingLab;
GO
CREATE OR ALTER PROCEDURE booking.Search
 @payload nvarchar(max),@start date,@end date,@guests int,
 @body nvarchar(max) OUTPUT,@code int OUTPUT,@error nvarchar(200) OUTPUT
AS
BEGIN
 SET NOCOUNT ON;
 -- API and worker share a JSON contract; keep the filter implementation independent of either HTTP stack.
 DECLARE @filters table([key] nvarchar(20) COLLATE Latin1_General_100_BIN2,[value] nvarchar(max),[type] int);
 INSERT @filters
 SELECT [key],[value],[type] FROM OPENJSON(@payload)
 WHERE [key] IN('country','cityId','q','sort','offset','limit','lat','lon','radiusKm','minPrice','maxPrice','minRating','propertyType');
 IF EXISTS(SELECT 1 FROM @filters WHERE [type] NOT IN(0,1,2) OR DATALENGTH([value])>8000)
 OR EXISTS(SELECT 1 FROM @filters GROUP BY [key] HAVING COUNT(*)>1)
 BEGIN SET @code=400; SET @error=N'Provide single, valid search filter values.'; RETURN; END;

 DECLARE @country nvarchar(4000)=UPPER(TRIM((SELECT [value] FROM @filters WHERE [key]='country'))),
  @q nvarchar(4000)=NULLIF(TRIM((SELECT [value] FROM @filters WHERE [key]='q')),N''),
  @kind nvarchar(4000)=(SELECT [value] FROM @filters WHERE [key]='propertyType'),
  @sort nvarchar(4000)=COALESCE((SELECT [value] FROM @filters WHERE [key]='sort'),N'price'),
  @city int=TRY_CONVERT(int,(SELECT NULLIF(TRIM([value]),N'') FROM @filters WHERE [key]='cityId')),
  @offset int=TRY_CONVERT(int,(SELECT NULLIF(TRIM([value]),N'') FROM @filters WHERE [key]='offset')),
  @limit int=TRY_CONVERT(int,(SELECT NULLIF(TRIM([value]),N'') FROM @filters WHERE [key]='limit')),
  @minPrice int=TRY_CONVERT(int,(SELECT NULLIF(TRIM([value]),N'') FROM @filters WHERE [key]='minPrice')),
  @maxPrice int=TRY_CONVERT(int,(SELECT NULLIF(TRIM([value]),N'') FROM @filters WHERE [key]='maxPrice')),
  @minRating decimal(18,8)=TRY_CONVERT(decimal(18,8),(SELECT NULLIF(TRIM([value]),N'') FROM @filters WHERE [key]='minRating')),
  @lat decimal(18,8)=TRY_CONVERT(decimal(18,8),(SELECT NULLIF(TRIM([value]),N'') FROM @filters WHERE [key]='lat')),
  @lon decimal(18,8)=TRY_CONVERT(decimal(18,8),(SELECT NULLIF(TRIM([value]),N'') FROM @filters WHERE [key]='lon')),
  @radius decimal(18,8)=TRY_CONVERT(decimal(18,8),(SELECT NULLIF(TRIM([value]),N'') FROM @filters WHERE [key]='radiusKm'));

 IF EXISTS(SELECT 1 FROM @filters WHERE [value] IS NOT NULL AND (
   ([key]='cityId' AND @city IS NULL) OR ([key]='offset' AND @offset IS NULL) OR
   ([key]='limit' AND @limit IS NULL) OR ([key]='minPrice' AND @minPrice IS NULL) OR
   ([key]='maxPrice' AND @maxPrice IS NULL) OR ([key]='minRating' AND @minRating IS NULL) OR
   ([key]='lat' AND @lat IS NULL) OR ([key]='lon' AND @lon IS NULL) OR ([key]='radiusKm' AND @radius IS NULL)))
 OR @country COLLATE Latin1_General_100_BIN2 NOT LIKE '[A-Z][A-Z]'
 OR LEN(@q)>100 OR @sort COLLATE Latin1_General_100_BIN2 NOT IN('price','relevance','rating','distance')
 OR (@sort IS NOT NULL AND DATALENGTH(@sort)<>DATALENGTH(TRIM(@sort)))
 OR (@kind IS NOT NULL AND (@kind COLLATE Latin1_General_100_BIN2 NOT IN('hotel','apartment') OR DATALENGTH(@kind)<>DATALENGTH(TRIM(@kind))))
 OR @city<=0 OR @offset NOT BETWEEN 0 AND 5000 OR @limit NOT BETWEEN 1 AND 100
 OR @minPrice NOT BETWEEN 0 AND 1000000 OR @maxPrice NOT BETWEEN 0 AND 1000000 OR @minPrice>@maxPrice
 OR @minRating NOT BETWEEN 0 AND 5
 OR @lat NOT BETWEEN -90 AND 90 OR @lon NOT BETWEEN -180 AND 180 OR @radius NOT BETWEEN 0.1 AND 500
 OR (@lat IS NULL AND @lon IS NOT NULL) OR (@lat IS NOT NULL AND @lon IS NULL)
 OR (@lat IS NULL AND (@radius IS NOT NULL OR @sort='distance'))
 BEGIN
  SET @code=400;
  SET @error=N'Check country, city, text, filters, sort or page bounds; geo search requires lat/lon and radius of 0.1–500 km when provided.';
  RETURN;
 END;

 SET @offset=COALESCE(@offset,0);
 SET @limit=COALESCE(@limit,100);
 DECLARE @nightCount int=DATEDIFF(day,@start,@end),@origin geography,
  @meters float=CONVERT(float,@radius)*1000.0,@latitudeBand float=CONVERT(float,@radius)/110.0;
 IF @lat IS NOT NULL SET @origin=geography::Point(CONVERT(float,@lat),CONVERT(float,@lon),4326);

 -- Scope the small city dimension first and calculate distance once per city, not per listing.
 -- The generous latitude prefilter has no antimeridian cut; STDistance handles poles and wraparound.
 CREATE TABLE #cities(Id int NOT NULL PRIMARY KEY,CityName nvarchar(80) NOT NULL,
  CountryCode char(2) NOT NULL,CountryName nvarchar(60) NOT NULL,DistanceMeters float NULL);
 INSERT #cities
 SELECT c.Id,c.Name,c.CountryCode,n.Name,d.Meters
 FROM booking.City c JOIN booking.Country n ON n.Code=c.CountryCode
 CROSS APPLY(SELECT CASE WHEN @origin IS NOT NULL AND c.Latitude IS NOT NULL
   THEN @origin.STDistance(geography::Point(CONVERT(float,COALESCE(c.Latitude,0)),CONVERT(float,COALESCE(c.Longitude,0)),4326))
   END AS Meters) d
 WHERE (@city IS NULL OR c.Id=@city) AND (@country IS NULL OR c.CountryCode=CONVERT(char(2),@country))
 AND (@radius IS NULL OR
    (c.Latitude BETWEEN @lat-@latitudeBand AND @lat+@latitudeBand AND d.Meters<=@meters))
 OPTION(RECOMPILE);

 -- Only trusted API adapters may supply the staged index candidate IDs.
 -- SQL always validates current availability, prices and other filters for this set.
 DECLARE @indexed bit=CASE WHEN JSON_QUERY(@payload,'$._listingIds') IS NULL THEN 0 ELSE 1 END;
 CREATE TABLE #candidate(Id int NOT NULL PRIMARY KEY);
 IF @indexed=1
  INSERT #candidate(Id)
  SELECT DISTINCT TOP(1024) TRY_CONVERT(int,[value])
  FROM OPENJSON(@payload,'$._listingIds') WHERE [type]=2 AND TRY_CONVERT(int,[value])>0;

 ;WITH searchRooms AS
 (
  SELECT r.Id,r.CityId,r.Name,r.Price,r.Currency,r.Capacity,r.HostSubject,r.PropertyType
  FROM #candidate x INNER LOOP JOIN booking.Room r WITH (FORCESEEK) ON r.Id=x.Id
  WHERE @indexed=1 AND r.IsFixture=0 AND r.Capacity>=@guests
  UNION ALL
  SELECT r.Id,r.CityId,r.Name,r.Price,r.Currency,r.Capacity,r.HostSubject,r.PropertyType
  FROM booking.Room r
  WHERE @indexed=0 AND r.IsFixture=0 AND r.Capacity>=@guests
 ), eligible AS
 (
  SELECT r.Id,r.CityId,r.Name,r.Price,r.Currency,r.Capacity,r.HostSubject,r.PropertyType,
   c.CityName,c.CountryCode,c.DistanceMeters,
   ISNULL(g.ReviewCount,0) AS ReviewCount,
   CAST(CAST(g.RatingSum AS decimal(19,8))/NULLIF(g.ReviewCount,0) AS decimal(9,6)) AS Rating,
   CASE WHEN @q IS NULL THEN 0
    WHEN hit.ListingPosition=1 AND LEN(@q)=LEN(r.Name) THEN 6
    WHEN hit.CityPosition=1 AND LEN(@q)=LEN(c.CityName) THEN 5
    WHEN hit.CountryPosition=1 AND LEN(@q)=LEN(c.CountryName) OR hit.CodePosition=1 AND LEN(@q)=2 THEN 4
    WHEN hit.ListingPosition=1 THEN 3
    WHEN hit.CityPosition=1 OR hit.CountryPosition=1 THEN 2
    ELSE 1 END AS Relevance
  FROM #cities c
  JOIN searchRooms r ON r.CityId=c.Id
  LEFT JOIN booking.Rating g ON g.RoomId=r.Id
  CROSS APPLY(SELECT
   CHARINDEX(@q COLLATE Latin1_General_100_CI_AI_SC,r.Name COLLATE Latin1_General_100_CI_AI_SC) AS ListingPosition,
   CHARINDEX(@q COLLATE Latin1_General_100_CI_AI_SC,c.CityName COLLATE Latin1_General_100_CI_AI_SC) AS CityPosition,
   CHARINDEX(@q COLLATE Latin1_General_100_CI_AI_SC,c.CountryName COLLATE Latin1_General_100_CI_AI_SC) AS CountryPosition,
   CHARINDEX(@q COLLATE Latin1_General_100_CI_AI_SC,c.CountryCode COLLATE Latin1_General_100_CI_AI_SC) AS CodePosition
  ) hit
  WHERE (@kind IS NULL OR r.PropertyType=@kind)
   AND (@q IS NULL OR hit.ListingPosition>0 OR hit.CityPosition>0 OR hit.CountryPosition>0
     OR (hit.CodePosition=1 AND LEN(@q)=2))
   AND (@minRating IS NULL OR @minRating=0 OR
      (g.ReviewCount>0 AND CONVERT(decimal(28,8),g.RatingSum)>=@minRating*g.ReviewCount))
   AND NOT EXISTS(SELECT 1 FROM booking.Night n WHERE n.RoomId=r.Id AND n.Night>=@start AND n.Night<@end)
 ), priced AS
 (
  SELECT e.*,rate.Amount
  FROM eligible e
  CROSS APPLY(SELECT COALESCE(SUM(CONVERT(bigint,p.Price)),0)+CONVERT(bigint,@nightCount-COUNT(*))*e.Price AS Amount
   FROM booking.PriceProjection p WHERE p.RoomId=e.Id AND p.Night>=@start AND p.Night<@end) rate
  WHERE (@minPrice IS NULL OR (e.Currency='EUR' AND rate.Amount>=CONVERT(bigint,@minPrice)*@nightCount))
    AND (@maxPrice IS NULL OR (e.Currency='EUR' AND rate.Amount<=CONVERT(bigint,@maxPrice)*@nightCount))
 ), ordered AS
 (
  SELECT *,ROW_NUMBER() OVER(ORDER BY
    CASE WHEN @sort='relevance' THEN Relevance END DESC,
    CASE WHEN @sort='rating' THEN Rating END DESC,
    CASE WHEN @sort='distance' AND DistanceMeters IS NULL THEN 1 ELSE 0 END,
    CASE WHEN @sort='distance' THEN DistanceMeters END,
    Amount,Id) AS ordinal
  FROM priced
 )
 SELECT * INTO #page FROM ordered WHERE ordinal>@offset AND ordinal<=@offset+@limit+1
 OPTION(RECOMPILE);

 SET @code=200;
 SET @body=(SELECT JSON_QUERY(COALESCE((SELECT Id AS id,CityId AS cityId,Name AS name,Price AS price,
   Currency AS currency,Capacity AS capacity,PropertyType AS propertyType,booking.DemoHostUsername(HostSubject) AS hostUsername,
   Amount AS amount,ReviewCount AS reviewCount,CONVERT(decimal(4,2),Rating) AS rating,
   CONVERT(decimal(12,2),CONVERT(decimal(19,6),Amount)/@nightCount) AS averageNightlyPrice,
   CityName AS cityName,CountryCode AS countryCode,CONVERT(decimal(10,3),DistanceMeters/1000.0) AS distanceKm
  FROM #page WHERE ordinal<=@offset+@limit ORDER BY ordinal FOR JSON PATH),N'[]')) AS rooms,
  CASE WHEN @offset+@limit<=5000 AND EXISTS(SELECT 1 FROM #page WHERE ordinal=@offset+@limit+1)
       THEN @offset+@limit END AS nextOffset
  FOR JSON PATH,WITHOUT_ARRAY_WRAPPER,INCLUDE_NULL_VALUES);
END;
GO
