USE BookingLab;
GO
SET NOCOUNT ON;
SET ANSI_NULLS ON; SET ANSI_PADDING ON; SET ANSI_WARNINGS ON; SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON; SET QUOTED_IDENTIFIER ON; SET NUMERIC_ROUNDABORT OFF;
SET XACT_ABORT ON;
DECLARE @target int=TRY_CONVERT(int,'$(ScaleCount)'),@batch int=25000,@lock int;
IF @target IS NULL OR @target<1 OR @target>9000000 THROW 51441,'ScaleCount must be between 1 and 9000000.',1;
EXEC @lock=sys.sp_getapplock @Resource='booking.catalog.scale', @LockMode='Exclusive', @LockOwner='Session', @LockTimeout=30000;
IF @lock<0 THROW 51442,'Another scale loader is active.',1;

CREATE TABLE #destinations(Ordinal int PRIMARY KEY,Id int NOT NULL,Name nvarchar(80) NOT NULL);
INSERT #destinations
 SELECT ROW_NUMBER() OVER(ORDER BY Id),Id,Name FROM booking.City WHERE Id BETWEEN 22 AND 106;
DECLARE @cities int=@@ROWCOUNT;
IF @cities<>85 THROW 51443,'Apply the expanded demo seed before scaling the catalog.',1;
DECLARE @done int=COALESCE((SELECT MAX(Id)-10000000 FROM booking.Room WHERE IsScaleSample=1 AND Id BETWEEN 10000001 AND 19000000),0);
DECLARE @created TABLE(Id int PRIMARY KEY);
WHILE @done<@target
BEGIN
 DECLARE @next int=IIF(@done+@batch>@target,@target,@done+@batch);
 BEGIN TRAN;
 INSERT booking.Room(Id,CityId,Name,Price,Capacity,HostSubject,HostedHostAccount,PropertyType,IsScaleSample)
  OUTPUT inserted.Id INTO @created
  SELECT 10000000+n.value,c.Id,
   CONCAT(c.Name,N' ',CASE WHEN n.value%2=0 THEN N'Hotel' ELSE N'Apartment' END,N' ',n.value),
   4000+CONVERT(int,(CONVERT(bigint,n.value)*7919)%44000),
   1+(n.value/5)%12,
   CONCAT(N'42000000-0000-4000-8000-00000000000',1+n.value%3),
   CONVERT(bigint,299999999781)+n.value%3,
   IIF(n.value%2=0,'hotel','apartment'),1
  FROM GENERATE_SERIES(@done+1,@next) n JOIN #destinations c ON c.Ordinal=1+(n.value-1)%@cities;
 INSERT booking.Rating(RoomId,RatingSum,ReviewCount)
  SELECT Id,(30+(Id*7)%21)*(1+Id%8),10*(1+Id%8) FROM @created WHERE Id%7<>0;
 COMMIT;
 SET @done=@next;
 DELETE @created;
 IF @done=@target OR @done%250000=0 RAISERROR('Committed %d synthetic listings.',0,1,@done) WITH NOWAIT;
END;
EXEC sys.sp_releaseapplock @Resource='booking.catalog.scale',@LockOwner='Session';
SELECT @done AS PersistentScaleListings;
GO
