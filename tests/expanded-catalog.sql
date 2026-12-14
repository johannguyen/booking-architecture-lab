USE BookingLab;
GO
SET NOCOUNT ON;
SET ANSI_NULLS ON; SET ANSI_PADDING ON; SET ANSI_WARNINGS ON; SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON; SET QUOTED_IDENTIFIER ON; SET NUMERIC_ROUNDABORT OFF;
DECLARE @start date=DATEADD(day,40,CONVERT(date,SYSUTCDATETIME())),@end date=DATEADD(day,42,CONVERT(date,SYSUTCDATETIME())),
 @city int=(SELECT Id FROM booking.City WHERE Name=N'Tokyo'),@body nvarchar(max),@code int,@error nvarchar(200),@request nvarchar(max);
IF @city IS NULL THROW 51445,'Missing Tokyo catalog seed.',1;
IF (SELECT COUNT(*) FROM booking.Country)<48 OR (SELECT COUNT(*) FROM booking.City)<106 OR
 (SELECT COUNT(*) FROM booking.Room WHERE IsFixture=0 AND IsScaleSample=0)<1593
 THROW 51446,'Expanded startup catalog incomplete.',1;

SET @request=(SELECT @city AS cityId,'JP' AS country,'hotel' AS propertyType,12000 AS maxPrice,
 3.5 AS minRating,'rating' AS sort,5 AS [limit] FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC booking.Search @request,@start,@end,2,@body OUTPUT,@code OUTPUT,@error OUTPUT;
IF @code<>200 OR NOT EXISTS(SELECT 1 FROM OPENJSON(@body,'$.rooms'))
 OR EXISTS(SELECT 1 FROM OPENJSON(@body,'$.rooms') WITH
 (kind varchar(9) '$.propertyType',country char(2) '$.countryCode',city int '$.cityId',cap int '$.capacity',
  price decimal(12,2) '$.averageNightlyPrice',rating decimal(4,2) '$.rating')
 WHERE kind IS NULL OR kind<>'hotel' OR country<>'JP' OR city<>@city OR cap<2 OR price>12000 OR rating<3.5)
 THROW 51447,'The combined city, hotel, price, capacity and rating filter returned unexpected results.',1;

SET @request=(SELECT @city AS cityId,'apartment' AS propertyType,4 AS [limit] FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
EXEC booking.Search @request,@start,@end,2,@body OUTPUT,@code OUTPUT,@error OUTPUT;
IF @code<>200 OR (SELECT COUNT(*) FROM OPENJSON(@body,'$.rooms'))<>4 OR JSON_VALUE(@body,'$.nextOffset')<>'4'
 OR EXISTS(SELECT 1 FROM OPENJSON(@body,'$.rooms') WITH(kind varchar(9) '$.propertyType') WHERE kind IS NULL OR kind<>'apartment')
 THROW 51448,'Apartment filtering or pagination failed.',1;

-- An explicitly booked night must stay unavailable without blocking the adjacent night.
DECLARE @room int=(SELECT TOP 1 Id FROM booking.Room WHERE CityId=@city AND PropertyType='apartment' ORDER BY Id DESC);
DECLARE @name nvarchar(120)=(SELECT Name FROM booking.Room WHERE Id=@room);
DECLARE @q nvarchar(max)=(SELECT @city AS cityId,@name AS q FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
BEGIN TRAN;
INSERT booking.Night(RoomId,Night,ChannelRef) VALUES(@room,@start,N'catalog-test');
EXEC booking.Search @q,@start,@end,2,@body OUTPUT,@code OUTPUT,@error OUTPUT;
IF @code<>200 OR EXISTS(SELECT 1 FROM OPENJSON(@body,'$.rooms') WITH(id int) WHERE id=@room)
 THROW 51449,'A blocked night was returned as bookable.',1;
DECLARE @next date=DATEADD(day,1,@start);
EXEC booking.Search @q,@next,@end,2,@body OUTPUT,@code OUTPUT,@error OUTPUT;
IF @code<>200 OR NOT EXISTS(SELECT 1 FROM OPENJSON(@body,'$.rooms') WITH(id int) WHERE id=@room)
 THROW 51450,'Adjacent dates incorrectly blocked.',1;
ROLLBACK;

SET @request=N'{"propertyType":"unsupported"}';
EXEC booking.Search @request,@start,@end,2,@body OUTPUT,@code OUTPUT,@error OUTPUT;
IF @code<>400 THROW 51451,'Invalid property type was not rejected.',1;
PRINT 'PASS: expanded countries, cities and listings; property type + price + rating + capacity; pagination and availability.';
GO
