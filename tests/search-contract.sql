-- Optional SQL Server integration check. Run with sqlcmd as the disposable
-- lab database owner after migrations/seed. All fixture writes roll back.
USE BookingLab;
GO
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON; SET ANSI_PADDING ON; SET ANSI_WARNINGS ON; SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON; SET QUOTED_IDENTIFIER ON; SET NUMERIC_ROUNDABORT OFF;
BEGIN TRY
 BEGIN TRAN;
 DECLARE @from date=DATEADD(day,400,CONVERT(date,SYSUTCDATETIME())),@until date,
   @lastNight date,@body nvarchar(max),@code int,@request nvarchar(max);
 SET @until=DATEADD(day,2,@from);
 SET @lastNight=DATEADD(day,1,@from);
 DECLARE @result table(StatusCode int,Body nvarchar(max));
 DECLARE @stay nvarchar(max)=JSON_OBJECT('subject':'ci-search-fixture','guests':2,'checkIn':@from,'checkOut':@until);

 -- Accent-insensitive literal text, country normalization and city expansion.
 SET @request=JSON_MODIFY(JSON_MODIFY(@stay,'$.country',' pt '),'$.q','graca');
 INSERT @result EXEC booking.Api 'search',@request;
 SELECT @body=Body,@code=StatusCode FROM @result;
 IF @code<>200 OR JSON_VALUE(@body,'$.rooms[0].id')<>'302'
 OR (SELECT COUNT(*) FROM OPENJSON(@body,'$.rooms'))<>1
  THROW 51400,'Accent-insensitive country/listing search failed.',1;

 DELETE @result;
 SET @request=JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(@stay,'$.lat',61.4981),'$.lon',23.7608),'$.radiusKm',0.1),'$.sort','distance');
 INSERT @result EXEC booking.Api 'search',@request;
 SELECT @body=Body,@code=StatusCode FROM @result;
 IF @code<>200 OR NOT EXISTS(SELECT 1 FROM OPENJSON(@body,'$.rooms'))
 OR EXISTS(SELECT 1 FROM OPENJSON(@body,'$.rooms') WITH(cityId int,distanceKm decimal(10,3)) WHERE cityId<>1 OR distanceKm IS NULL OR distanceKm>0.1)
  THROW 51401,'City-centre radius filtering failed.',1;

 DELETE @result;
 SET @request=JSON_MODIFY(JSON_MODIFY(@stay,'$.cityId',1),'$.limit',1);
 INSERT @result EXEC booking.Api 'search',@request;
 SELECT @body=Body,@code=StatusCode FROM @result;
 DECLARE @next int=TRY_CONVERT(int,JSON_VALUE(@body,'$.nextOffset')),@first int=TRY_CONVERT(int,JSON_VALUE(@body,'$.rooms[0].id'));
 IF @code<>200 OR @next IS NULL OR @next<>1 OR @first IS NULL
  THROW 51402,'First page or nextOffset invalid.',1;
 DELETE @result;
 SET @request=JSON_MODIFY(@request,'$.offset',@next);
 INSERT @result EXEC booking.Api 'search',@request;
 SELECT @body=Body,@code=StatusCode FROM @result;
 IF @code<>200 OR JSON_VALUE(@body,'$.rooms[0].id') IS NULL OR TRY_CONVERT(int,JSON_VALUE(@body,'$.rooms[0].id'))=@first
  THROW 51403,'Stable paging did not advance.',1;

 -- A checkout-day occupancy is outside [checkIn, checkOut); a held night inside
 -- the stay blocks the listing. Set a known rating and a single projected rate.
 DELETE FROM booking.Night WHERE RoomId=101 AND Night BETWEEN @from AND @until;
 INSERT booking.Night(RoomId,Night,ChannelRef) VALUES(101,@until,N'ci-search-fixture');
 DELETE FROM booking.PriceProjection WHERE RoomId=101 AND Night BETWEEN @from AND @until;
 INSERT booking.PriceProjection(RoomId,Night,Price,Version) VALUES(101,@from,14000,77);
 UPDATE booking.Room SET Price=12000 WHERE Id=101;
 UPDATE booking.Rating SET RatingSum=9,ReviewCount=2 WHERE RoomId=101;
 IF @@ROWCOUNT=0 INSERT booking.Rating(RoomId,RatingSum,ReviewCount) VALUES(101,9,2);
 SET @request=JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(@stay,'$.q','Tammer Ranta'),'$.minPrice',13000),'$.maxPrice',13000),'$.minRating',4.5);
 DELETE @result;
 INSERT @result EXEC booking.Api 'search',@request;
 SELECT @body=Body,@code=StatusCode FROM @result;
 IF @code<>200 OR COALESCE(JSON_VALUE(@body,'$.rooms[0].id'),'')<>'101'
 OR COALESCE(TRY_CONVERT(decimal(12,2),JSON_VALUE(@body,'$.rooms[0].averageNightlyPrice')),0)<>13000
 OR COALESCE(JSON_VALUE(@body,'$.rooms[0].amount'),'')<>'26000'
  THROW 51404,'Projected rates, price/rating filters, or exclusive checkout failed.',1;

 INSERT booking.Night(RoomId,Night,ChannelRef) VALUES(101,@lastNight,N'ci-search-fixture');
 DELETE @result;
 INSERT @result EXEC booking.Api 'search',@request;
 SELECT @body=Body,@code=StatusCode FROM @result;
 IF @code<>200 OR EXISTS(SELECT 1 FROM OPENJSON(@body,'$.rooms'))
  THROW 51405,'Listing with held night was returned.',1;

 DELETE @result;
 SET @request=JSON_MODIFY(@stay,'$.radiusKm',10);
 INSERT @result EXEC booking.Api 'search',@request;
 IF NOT EXISTS(SELECT 1 FROM @result WHERE StatusCode=400) THROW 51406,'Radius with no coordinates was accepted.',1;

 ROLLBACK TRAN;
 PRINT 'PASS: city/text/geo, pagination, projected price/rating, and exclusive stay availability.';
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK TRAN;
 THROW;
END CATCH;
GO
