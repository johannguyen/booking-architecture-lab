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

 ;WITH eligible AS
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
  JOIN booking.Room r ON r.CityId=c.Id AND r.IsFixture=0 AND r.Capacity>=@guests
  LEFT JOIN booking.Rating g ON g.RoomId=r.Id
  CROSS APPLY(SELECT
   CHARINDEX(@q COLLATE Latin1_General_100_CI_AI_SC,r.Name COLLATE Latin1_General_100_CI_AI_SC) AS ListingPosition,
   CHARINDEX(@q COLLATE Latin1_General_100_CI_AI_SC,c.CityName COLLATE Latin1_General_100_CI_AI_SC) AS CityPosition,
   CHARINDEX(@q COLLATE Latin1_General_100_CI_AI_SC,c.CountryName COLLATE Latin1_General_100_CI_AI_SC) AS CountryPosition,
   CHARINDEX(@q COLLATE Latin1_General_100_CI_AI_SC,c.CountryCode COLLATE Latin1_General_100_CI_AI_SC) AS CodePosition
  ) hit
  WHERE (@indexed=0 OR EXISTS(SELECT 1 FROM #candidate x WHERE x.Id=r.Id))
   AND (@kind IS NULL OR r.PropertyType=@kind)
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
CREATE OR ALTER PROCEDURE booking.Api @action nvarchar(32),@payload nvarchar(max)
AS
BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON;
 DECLARE @code int=200,@body nvarchar(max),@error nvarchar(200),@today date=CONVERT(date,SYSUTCDATETIME()),
  @id uniqueidentifier,@state varchar(28),@customer uniqueidentifier,@acct bigint,
  @rq uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.requestId')),
  @subject nvarchar(4000)=JSON_VALUE(@payload,'$.subject'),@name nvarchar(4000)=TRIM(JSON_VALUE(@payload,'$.name')),
  @room int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.roomId')),@city int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.cityId')),
  @start date=TRY_CONVERT(date,JSON_VALUE(@payload,'$.checkIn'),23),@end date=TRY_CONVERT(date,JSON_VALUE(@payload,'$.checkOut'),23),
  @guests int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.guests')),@amount int,@curr char(3),@expiry datetime2,
  @payoutEligibleAt datetime2(0),
  @paymentMode varchar(8)=IIF(JSON_VALUE(@payload,'$.paymentMode')='hosted','hosted','bundled'),@originalMode varchar(8),
  @reservation uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.reservationId'));
 SELECT @customer=Id,@acct=BankAccount FROM booking.Customer WHERE OidcSubject=@subject;
 IF @action NOT IN('health') AND (@subject IS NULL OR LEN(@subject) NOT BETWEEN 1 AND 255)
 BEGIN SELECT 401 AS StatusCode,N'{"error":"A verified Keycloak subject is required."}' AS Body; RETURN; END;
 IF @action IN('quote','reserve','message','review','cancel','payout') AND (@customer IS NULL OR (@paymentMode='bundled' AND @acct IS NULL))
 BEGIN SELECT 409 AS StatusCode,N'{"error":"Set up your demo account and wait until it is ready."}' AS Body; RETURN; END;
 IF @action IN('quote','search','channel') AND (@start IS NULL OR @end IS NULL OR @start<@today OR DATEDIFF(day,@start,@end) NOT BETWEEN 1 AND 30)
 BEGIN SELECT 400 AS StatusCode,N'{"error":"Choose a future stay of 1–30 nights."}' AS Body; RETURN; END;
 IF @action IN('quote','search') AND (@guests IS NULL OR @guests NOT BETWEEN 1 AND 12)
 BEGIN SELECT 400 AS StatusCode,N'{"error":"Choose 1–12 guests."}' AS Body; RETURN; END;
 IF @action='health' SET @body=N'{"status":"ok"}';
 ELSE IF @action='catalog'
 SET @body=(SELECT
  JSON_QUERY((SELECT Code AS code,Name AS name FROM booking.Country ORDER BY Name FOR JSON PATH)) AS countries,
  JSON_QUERY((SELECT Id AS id,CountryCode AS countryCode,Name AS name,Latitude AS latitude,Longitude AS longitude FROM booking.City ORDER BY Name FOR JSON PATH)) AS cities,
  JSON_QUERY((SELECT Id AS id,CityId AS cityId,Name AS name,Price AS price,Currency AS currency,Capacity AS capacity,booking.DemoHostUsername(HostSubject) AS hostUsername
   FROM booking.Room WHERE IsFixture=0 AND IsScaleSample=0 ORDER BY Name FOR JSON PATH)) AS rooms
  FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 ELSE IF @action='accounts'
 SET @body=(SELECT JSON_QUERY((SELECT Id AS id,Name AS name,BankAccount AS bankAccount,IIF(BankAccount IS NULL AND @paymentMode='bundled','Pending','Ready') AS status FROM booking.Customer WHERE Id=@customer FOR JSON PATH,INCLUDE_NULL_VALUES)) AS accounts FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 ELSE IF @action='createAccount'
 BEGIN
  IF @name IS NULL OR LEN(@name) NOT BETWEEN 1 AND 80
   BEGIN SET @code=400; SET @error=N'Provide a demo account name (1–80 characters).'; END
  ELSE
  BEGIN
   DECLARE @profileLock int,@profileResource nvarchar(255)=CONCAT('booking.profile:',CONVERT(varchar(64),HASHBYTES('SHA2_256',@subject),2));
   BEGIN TRAN;
   EXEC @profileLock=sys.sp_getapplock @Resource=@profileResource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
   IF @profileLock<0 THROW 51000,'Could not claim customer profile.',1;
   SELECT @id=Id FROM booking.Customer WHERE OidcSubject=@subject;
   IF @id IS NULL
   BEGIN
    SET @id=NEWID();
    INSERT booking.Customer(Id,Name,BankAccount,TokenHash,OidcSubject) VALUES(@id,@name,NULL,CRYPT_GEN_RANDOM(32),@subject);
    SET @code=IIF(@paymentMode='hosted',201,202);
   END;
   IF @paymentMode='bundled' AND EXISTS(SELECT 1 FROM booking.Customer WHERE Id=@id AND BankAccount IS NULL)
    AND NOT EXISTS(SELECT 1 FROM booking.ProvisionJob WHERE Id=@id)
    INSERT booking.ProvisionJob(Id) VALUES(@id);
   SET @body=(SELECT Id AS id,Name AS name,BankAccount AS bankAccount,IIF(BankAccount IS NULL AND @paymentMode='bundled','Pending','Ready') AS status
      FROM booking.Customer WHERE Id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER,INCLUDE_NULL_VALUES);
   COMMIT;
  END
 END
 ELSE IF @action='search'
  EXEC booking.Search @payload,@start,@end,@guests,@body OUTPUT,@code OUTPUT,@error OUTPUT;
 ELSE IF @action='quote'
 BEGIN
  SELECT @curr=r.Currency,@amount=(SELECT COALESCE(SUM(COALESCE(p.ManualPrice,p.AutomaticPrice)),0)+(DATEDIFF(day,@start,@end)-COUNT(p.AutomaticPrice))*r.Price FROM booking.Nights(@start,@end) n
   LEFT JOIN booking.NightPrice p ON p.RoomId=r.Id AND p.Night=n.Night)
   FROM booking.Room r WHERE r.Id=@room AND r.IsFixture=0 AND r.Capacity>=@guests;
  IF @amount IS NULL BEGIN SET @code=404; SET @error=N'Room not found for that guest count.'; END
  ELSE IF EXISTS(SELECT 1 FROM booking.Night WHERE RoomId=@room AND Night>=@start AND Night<@end)
   BEGIN SET @code=409; SET @error=N'Room is no longer available.'; END
  ELSE
  BEGIN
   SET @id=NEWID(); SET @expiry=DATEADD(minute,2,SYSUTCDATETIME());
   INSERT booking.Quote VALUES(@id,@customer,@room,@start,@end,@guests,@amount,@curr,@expiry);
   SET @body=(SELECT @id AS id,@amount AS amount,@curr AS currency,CONVERT(varchar(33),@expiry,126)+'Z' AS expiresAt FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
  END
 END
 ELSE IF @action='reserve'
 BEGIN
  DECLARE @quote uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.quoteId'));
  EXEC booking.Reserve @customer,@quote,@rq,'normal',@id OUTPUT,@state OUTPUT,@code OUTPUT,@paymentMode;
  IF @code=400 SET @error=N'A quote and UUID Idempotency-Key are required.';
  ELSE IF @code=409 SET @error=N'Quote expired, dates unavailable, or request key conflicts. Refresh and retry.';
  ELSE SET @body=(SELECT @id AS id,@state AS status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 END
 ELSE IF @action='reservations'
 SET @body=(SELECT JSON_QUERY((SELECT TOP(100) r.Id AS id,r.RoomId AS roomId,pr.Name AS roomName,r.CheckIn AS checkIn,r.CheckOut AS checkOut,r.Status AS status,
  r.Amount AS amount,r.Currency AS currency,ISNULL(p.State,'Queued') AS paymentState,ISNULL(e.State,'Waiting') AS emailState,
  r.PaymentMode AS paymentMode,CASE WHEN p.Operation='checkout' THEN p.BankTransferId END AS bankIntentId,
  rf.State AS refundState,rf.BankDispositionId AS refundBankDispositionId,
  rf.BankDispositionTransferId AS refundBankTransferId,
  COALESCE(hp.State,CASE WHEN r.PaymentMode='hosted' AND r.Status='Confirmed' AND COALESCE(r.HostedPayee,pr.HostedHostAccount)>0 THEN 'Scheduled' END) AS payoutState,
  CASE WHEN r.PaymentMode='hosted' AND COALESCE(r.HostedPayee,pr.HostedHostAccount)>0 THEN
    CONVERT(varchar(33),r.PayoutEligibleAt,126)+'Z' END AS payoutEligibleAt,
  hp.BankDispositionId AS payoutBankDispositionId,hp.BankDispositionTransferId AS payoutBankTransferId,
  JSON_QUERY((SELECT TOP(100) m.Sequence AS sequence,m.Text AS text,CONVERT(varchar(33),m.CreatedAt,126)+'Z' AS createdAt
    FROM booking.Message m WHERE m.ReservationId=r.Id ORDER BY m.Sequence FOR JSON PATH)) AS messages
  FROM booking.Reservation r JOIN booking.Room pr ON pr.Id=r.RoomId
   LEFT JOIN booking.PaymentJob rf ON rf.ReservationId=r.Id AND rf.Operation='hostrefund'
   LEFT JOIN booking.PaymentJob hp ON hp.ReservationId=r.Id AND hp.Operation='hostpayout'
   LEFT JOIN booking.PaymentJob p ON p.ReservationId=r.Id AND p.Operation IN('pay','checkout')
   LEFT JOIN booking.Event e ON e.ReservationId=r.Id AND e.Kind='confirmation'
  WHERE r.CustomerId=@customer ORDER BY r.CreatedAt DESC FOR JSON PATH)) AS reservations FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 ELSE IF @action='pricing'
 BEGIN
  DECLARE @date date=TRY_CONVERT(date,JSON_VALUE(@payload,'$.date'),23),@price int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.price')),
   @ver bigint=TRY_CONVERT(bigint,JSON_VALUE(@payload,'$.version')),@next bigint,@eff int,
   @manual bit=IIF(JSON_VALUE(@payload,'$.source')='automatic',0,1);
  IF @ver IS NULL OR @ver<0 OR @date IS NULL OR @date<@today OR (@price IS NULL AND ISNULL(JSON_VALUE(@payload,'$.clear'),'false')<>'true') OR @price NOT BETWEEN 1 AND 1000000
   BEGIN SET @code=400; SET @error=N'Provide a date, price in cents and the expected version.'; END
  ELSE IF NOT EXISTS(SELECT 1 FROM booking.Room WHERE Id=@room AND IsFixture=0)
   BEGIN SET @code=404; SET @error=N'Room not found.'; END
  ELSE
  BEGIN
   EXEC booking.PricePatch @room,@date,@price,@ver,@manual,@next OUTPUT,@eff OUTPUT;
   IF @next IS NULL
   BEGIN
    SET @code=409;
    SET @body=(SELECT N'Price changed. Use the current version.' AS error,
     ISNULL(p.Version,0) AS version,COALESCE(p.ManualPrice,p.AutomaticPrice,r.Price) AS price FROM booking.Room r
     LEFT JOIN booking.NightPrice p ON p.RoomId=r.Id AND p.Night=@date WHERE r.Id=@room FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
   END
   ELSE SET @body=(SELECT @eff AS price,@next AS version FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
  END
 END
 ELSE IF @action='channelStatus'
 SET @body=(SELECT JSON_QUERY((SELECT TOP(100) q.RoomId AS roomId,q.ChannelRef AS reference,q.CheckIn AS checkIn,q.CheckOut AS checkOut,q.State AS state
  FROM booking.ChannelRequest q JOIN booking.Room r ON r.Id=q.RoomId AND r.IsFixture=0 ORDER BY CheckIn DESC FOR JSON PATH)) AS requests FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 ELSE IF @action='channel'
 BEGIN
  DECLARE @ref nvarchar(4000)=TRIM(JSON_VALUE(@payload,'$.reference'));
  IF @ref IS NULL OR LEN(@ref) NOT BETWEEN 1 AND 80 OR NOT EXISTS(SELECT 1 FROM booking.Room WHERE Id=@room AND IsFixture=0)
   BEGIN SET @code=400; SET @error=N'Provide a room and channel reference.'; END
  ELSE
  BEGIN
   BEGIN TRY
   BEGIN TRAN;
   SELECT @state=CASE WHEN CheckIn=@start AND CheckOut=@end THEN State ELSE 'ReferenceConflict' END
   FROM booking.ChannelRequest WITH(UPDLOCK,HOLDLOCK) WHERE RoomId=@room AND ChannelRef=@ref;
   IF @state IS NULL
   BEGIN
    INSERT booking.ChannelRequest VALUES(@room,@ref,@start,@end,'Imported');
    INSERT booking.Night(RoomId,Night,ChannelRef) SELECT @room,Night,@ref FROM booking.Nights(@start,@end);
    SET @state='Imported';
   END;
   COMMIT;
   END TRY
   BEGIN CATCH
   IF XACT_STATE()<>0 ROLLBACK;
   IF ERROR_NUMBER() NOT IN(2601,2627,1205) THROW;
   SET @state='Conflict';
   BEGIN TRAN;
   IF NOT EXISTS(SELECT 1 FROM booking.ChannelRequest WITH(UPDLOCK,HOLDLOCK) WHERE RoomId=@room AND ChannelRef=@ref)
    INSERT booking.ChannelRequest VALUES(@room,@ref,@start,@end,'Conflict');
   ELSE SELECT @state=CASE WHEN CheckIn=@start AND CheckOut=@end THEN State ELSE 'ReferenceConflict' END
     FROM booking.ChannelRequest WHERE RoomId=@room AND ChannelRef=@ref;
   COMMIT;
   END CATCH;
   SET @code=IIF(@state='ReferenceConflict',409,200);
   SET @body=(SELECT @state AS state FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
  END
 END
 ELSE IF @action IN('message','review','cancel','payout')
 BEGIN
  BEGIN TRAN;
  SELECT @room=RoomId,@amount=Amount,@state=Status,@end=CheckOut,@originalMode=PaymentMode,@payoutEligibleAt=PayoutEligibleAt FROM booking.Reservation WITH(UPDLOCK) WHERE Id=@reservation AND CustomerId=@customer;
  IF @room IS NULL BEGIN SET @code=404; SET @error=N'Reservation not found.'; END
  ELSE IF @originalMode='hosted' AND @action='cancel'
  BEGIN
   IF @state IN('RefundPending','Refunded','RefundReview')
    SET @body=(SELECT @state AS status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
   ELSE IF @state='PendingPayment'
   BEGIN SET @code=409; SET @error=N'Decline the pending approval at the bank, or wait for its result.'; END
   ELSE IF @state<>'Confirmed'
   BEGIN SET @code=409; SET @error=N'Only a confirmed booking can be refunded.'; END
   ELSE IF EXISTS(SELECT 1 FROM booking.PaymentJob WHERE ReservationId=@reservation AND Operation='hostpayout')
   BEGIN SET @code=409; SET @error=N'Host payout has started. The bank will not refund an intent reserved for payout.'; END
   ELSE
   BEGIN
    DECLARE @checkoutIntent uniqueidentifier=(SELECT BankTransferId FROM booking.PaymentJob
      WHERE ReservationId=@reservation AND Operation='checkout' AND State='Settled');
    IF @checkoutIntent IS NULL
    BEGIN SET @code=409; SET @error=N'Bank settlement has not been reconciled.'; END
    ELSE
    BEGIN
     INSERT booking.PaymentJob(Id,ReservationId,Operation,FromAccount,ToAccount,Amount,Mode,BankTransferId)
      VALUES(NEWID(),@reservation,'hostrefund',0,0,@amount,'normal',@checkoutIntent);
     UPDATE booking.Reservation SET Status='RefundPending' WHERE Id=@reservation;
     SET @code=202;
     SET @body=N'{"status":"RefundPending"}';
    END
   END
  END
  ELSE IF @originalMode='hosted' AND @action='payout'
  BEGIN
   -- Hosted payouts are automatic, not a way for a browser to force the release date.
   DECLARE @hostedPayoutState varchar(16)=(SELECT State FROM booking.PaymentJob
    WHERE ReservationId=@reservation AND Operation='hostpayout');
   IF @state<>'Confirmed'
   BEGIN SET @code=409; SET @error=N'Only a confirmed hosted booking is eligible for payout.'; END
   ELSE IF @hostedPayoutState IS NULL AND @payoutEligibleAt>SYSUTCDATETIME()
   BEGIN SET @code=409; SET @error=N'Hosted payouts are released five minutes after the scheduled 11:00 UTC checkout.'; END
   ELSE IF @hostedPayoutState IS NULL AND NOT EXISTS(SELECT 1 FROM booking.Reservation r JOIN booking.Room m ON m.Id=r.RoomId
      WHERE r.Id=@reservation AND COALESCE(r.HostedPayee,m.HostedHostAccount)>0)
   BEGIN SET @code=409; SET @error=N'No hosted bank account is configured for this room.'; END
   ELSE
   BEGIN
    SET @code=IIF(@hostedPayoutState IS NULL,202,200);
    SET @body=(SELECT COALESCE(@hostedPayoutState,'Scheduled') AS payoutState,
      CONVERT(varchar(33),@payoutEligibleAt,126)+'Z' AS payoutEligibleAt
     FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
   END
  END
  ELSE IF @action='message'
  BEGIN
   DECLARE @message nvarchar(4000)=TRIM(JSON_VALUE(@payload,'$.text')),@seq int,@priorMessage nvarchar(1000);
   IF @rq IS NULL OR @message IS NULL OR LEN(@message) NOT BETWEEN 1 AND 1000
    BEGIN SET @code=400; SET @error=N'Use a message of 1–1000 characters and a UUID Idempotency-Key.'; END
   ELSE
   BEGIN
    SELECT @seq=Sequence,@priorMessage=Text FROM booking.Message WHERE ReservationId=@reservation AND ClientKey=@rq;
    IF @seq IS NULL
    BEGIN
     UPDATE booking.Reservation SET NextMessage=NextMessage+1 WHERE Id=@reservation;
     SELECT @seq=NextMessage FROM booking.Reservation WHERE Id=@reservation;
     INSERT booking.Message(ReservationId,Sequence,ClientKey,Text) VALUES(@reservation,@seq,@rq,@message);
    END
    ELSE IF @priorMessage<>@message BEGIN SET @code=409; SET @error=N'This key was used for a different message.'; END;
    SET @body=(SELECT @seq AS sequence FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
   END
  END
  ELSE IF @action='review'
  BEGIN
   DECLARE @stars int=TRY_CONVERT(int,JSON_VALUE(@payload,'$.stars')),@already int=(SELECT Stars FROM booking.Review WHERE ReservationId=@reservation);
   IF @stars IS NULL OR @stars NOT BETWEEN 1 AND 5 BEGIN SET @code=400; SET @error=N'Choose 1–5 stars.'; END
   ELSE IF @state<>'Confirmed' OR @end>@today BEGIN SET @code=409; SET @error=N'Reviews open after a confirmed stay ends.'; END
   ELSE IF @already IS NOT NULL AND @already<>@stars BEGIN SET @code=409; SET @error=N'This stay already has a published review.'; END
   ELSE IF @already IS NULL
   BEGIN
    INSERT booking.Review VALUES(@reservation,@stars);
    INSERT booking.Event(Kind,ReservationId,Payload) SELECT 'review',@reservation,(SELECT @stars AS stars FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
   END;
  END
  ELSE IF @action='cancel'
  BEGIN
   IF @state='PendingPayment'
   BEGIN
    UPDATE booking.PaymentJob SET State='Rejected' WHERE ReservationId=@reservation AND Operation='pay' AND State='Queued' AND Attempts=0;
    IF @@ROWCOUNT=1 SET @state='Cancelled'; ELSE SET @state='CancelPending';
    UPDATE booking.Reservation SET Status=@state WHERE Id=@reservation;
    IF @state='Cancelled' DELETE booking.Night WHERE ReservationId=@reservation;
   END
   ELSE IF @state='Confirmed'
   BEGIN
    DECLARE @transfer uniqueidentifier=(SELECT BankTransferId FROM booking.PaymentJob WHERE ReservationId=@reservation AND Operation='pay'),
     @paid bit=IIF(EXISTS(SELECT 1 FROM booking.PaymentJob WHERE ReservationId=@reservation AND Operation='payout' AND State='Settled'),1,0);
    IF EXISTS(SELECT 1 FROM booking.PaymentJob WHERE ReservationId=@reservation AND Operation='payout' AND State IN('Queued','Pending','Unknown'))
    BEGIN SET @code=409; SET @error=N'Payout outcome is pending. Reconcile it before refund.'; END
    ELSE
    BEGIN
     INSERT booking.HostLedger(ReservationId,Kind,Amount) VALUES(@reservation,'refundAdjustment',-@amount);
     IF @paid=1
      -- After payout, send a compensating merchant-to-guest transfer, not a second reversal.
      INSERT booking.PaymentJob(Id,ReservationId,Operation,FromAccount,ToAccount,Amount,Mode)
      VALUES(NEWID(),@reservation,'compensate',100000000001,@acct,@amount,'normal');
     ELSE
      INSERT booking.PaymentJob(Id,ReservationId,Operation,FromAccount,ToAccount,Amount,Mode,BankTransferId)
      VALUES(NEWID(),@reservation,'refund',100000000001,@acct,@amount,'normal',@transfer);
     SET @state='RefundPending'; UPDATE booking.Reservation SET Status=@state WHERE Id=@reservation;
    END
   END;
   SET @body=(SELECT @state AS status FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
  END
  ELSE IF @action='payout'
  BEGIN
   DECLARE @host bigint=(SELECT HostAccount FROM booking.Room WHERE Id=@room),@payoutLock int,@available bigint,@payoutAmount int, @payoutResource nvarchar(255)=CONCAT('booking.host:',(SELECT HostAccount FROM booking.Room WHERE Id=@room));
   IF @state<>'Confirmed' OR @end>@today BEGIN SET @code=409; SET @error=N'Payouts open after a confirmed stay ends.'; END
   ELSE IF @host=100000000001 BEGIN SET @code=409; SET @error=N'No separate host bank account is configured for this room.'; END
   ELSE IF NOT EXISTS(SELECT 1 FROM booking.PaymentJob WHERE ReservationId=@reservation AND Operation='payout')
   BEGIN
    EXEC @payoutLock=sys.sp_getapplock @Resource=@payoutResource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
    IF @payoutLock<0 THROW 51000,'Could not claim payout.',1;
    SELECT @available=COALESCE(SUM(CONVERT(bigint,h.Amount)),0) FROM booking.HostLedger h
      JOIN booking.Reservation r ON r.Id=h.ReservationId JOIN booking.Room m ON m.Id=r.RoomId WHERE m.HostAccount=@host AND r.CheckOut<=@today;
    SELECT @available=@available-COALESCE(SUM(CONVERT(bigint,j.Amount)),0) FROM booking.PaymentJob j
      WHERE j.Operation='payout' AND j.ToAccount=@host AND j.State IN('Queued','Pending','Unknown');
    SET @payoutAmount=CASE WHEN @available<1 THEN 0 WHEN @available<@amount THEN CONVERT(int,@available) ELSE @amount END;
    IF @payoutAmount=0 BEGIN SET @code=409; SET @error=N'No positive host balance available for payout.'; END
    ELSE INSERT booking.PaymentJob(Id,ReservationId,Operation,FromAccount,ToAccount,Amount,Mode)
      VALUES(NEWID(),@reservation,'payout',100000000001,@host,@payoutAmount,'normal');
   END;
  END;
  COMMIT;
 END
 ELSE IF @action='scenario'
 BEGIN
  DECLARE @scenario varchar(40)=JSON_VALUE(@payload,'$.scenario');
  EXEC booking.Scenario @scenario,@code OUTPUT,@body OUTPUT;
 END
 ELSE BEGIN SET @code=404; SET @error=N'Unknown operation.'; END;
 IF @error IS NOT NULL SET @body=(SELECT @error AS error FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 SELECT @code AS StatusCode,ISNULL(@body,N'{}') AS Body;
END;
GO
