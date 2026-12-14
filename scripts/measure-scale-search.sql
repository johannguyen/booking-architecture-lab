USE BookingLab;
GO
SET NOCOUNT ON;
SET ANSI_NULLS ON; SET ANSI_PADDING ON; SET ANSI_WARNINGS ON; SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON; SET QUOTED_IDENTIFIER ON; SET NUMERIC_ROUNDABORT OFF;
DECLARE @total bigint=(SELECT COUNT_BIG(*) FROM booking.Room WHERE IsScaleSample=1);
IF @total<1000 THROW 51460,'Load at least 1,000 synthetic listings before benchmarking.',1;
DECLARE @city int=(SELECT Id FROM booking.City WHERE Name=N'Tokyo'),@start date=DATEADD(day,40,CONVERT(date,SYSUTCDATETIME())),
 @end date=DATEADD(day,43,CONVERT(date,SYSUTCDATETIME())),@run int=0,@before datetime2(7),@ms decimal(12,2),
 @body nvarchar(max),@code int,@error nvarchar(200),@request nvarchar(max),@label nvarchar(80);
DECLARE @times table(QueryName nvarchar(80),Milliseconds decimal(12,2),Returned int);
WHILE @run<3
BEGIN
 SET @request=CASE @run WHEN 0 THEN (SELECT @city AS cityId,'hotel' AS propertyType,32000 AS maxPrice,3.5 AS minRating,12 AS [limit] FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)
  WHEN 1 THEN N'{"country":"JP","propertyType":"apartment","sort":"rating","limit":12}'
  ELSE N'{"maxPrice":12000,"sort":"price","limit":12}' END;
 SET @label=CASE @run WHEN 0 THEN N'Tokyo hotels by budget + rating' WHEN 1 THEN N'Japan apartments by rating' ELSE N'Worldwide budget search' END;
 SET @before=SYSUTCDATETIME();
 EXEC booking.Search @request,@start,@end,2,@body OUTPUT,@code OUTPUT,@error OUTPUT;
 SET @ms=DATEDIFF_BIG(MICROSECOND,@before,SYSUTCDATETIME())/1000.0;
 IF @code<>200 OR (SELECT COUNT(*) FROM OPENJSON(@body,'$.rooms'))<>12
  THROW 51461,'Scale search did not return one full bounded page.',1;
 INSERT @times SELECT @label,@ms,COUNT(*) FROM OPENJSON(@body,'$.rooms');
 SET @run+=1;
END;
SELECT (SELECT COUNT(*) FROM booking.Country) AS Countries,(SELECT COUNT(*) FROM booking.City) AS Cities,@total AS SyntheticListings;
SELECT * FROM @times;
PRINT 'PASS: actual shared SQL search procedure; bounded pages under the scale dataset.';
GO
