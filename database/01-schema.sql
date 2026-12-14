IF DB_ID('BookingLab') IS NULL CREATE DATABASE BookingLab;
GO
USE BookingLab;
GO
IF SCHEMA_ID('booking') IS NULL EXEC('CREATE SCHEMA booking');
GO
IF OBJECT_ID('booking.Room','U') IS NULL
BEGIN
 CREATE TABLE booking.Country(Code char(2) PRIMARY KEY, Name nvarchar(60) NOT NULL);
 CREATE TABLE booking.City(Id int PRIMARY KEY, CountryCode char(2) NOT NULL REFERENCES booking.Country(Code), Name nvarchar(80) NOT NULL);
 CREATE TABLE booking.Room(Id int PRIMARY KEY, CityId int NOT NULL REFERENCES booking.City(Id), Name nvarchar(120) NOT NULL,
   Price int NOT NULL CHECK(Price BETWEEN 1 AND 1000000), Capacity int NOT NULL, Currency char(3) NOT NULL DEFAULT 'EUR',
   HostAccount bigint NOT NULL DEFAULT 200000000001, IsFixture bit NOT NULL DEFAULT 0);
 CREATE INDEX IX_Room_City_Capacity ON booking.Room(CityId,Capacity) INCLUDE(Name,Price,Currency);
 CREATE TABLE booking.Customer(Id uniqueidentifier PRIMARY KEY, Name nvarchar(80) NOT NULL, BankAccount bigint NULL,
   TokenHash binary(32) NOT NULL UNIQUE, CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
 CREATE TABLE booking.NightPrice(RoomId int NOT NULL REFERENCES booking.Room(Id), Night date NOT NULL,
   AutomaticPrice int NOT NULL, ManualPrice int NULL, Version bigint NOT NULL, PRIMARY KEY(RoomId,Night));
 CREATE TABLE booking.PriceProjection(RoomId int NOT NULL, Night date NOT NULL, Price int NOT NULL, Version bigint NOT NULL,
   PRIMARY KEY(RoomId,Night));
 CREATE TABLE booking.Quote(Id uniqueidentifier PRIMARY KEY, CustomerId uniqueidentifier NOT NULL REFERENCES booking.Customer(Id),
   RoomId int NOT NULL REFERENCES booking.Room(Id), CheckIn date NOT NULL, CheckOut date NOT NULL,
   Guests int NOT NULL, Amount int NOT NULL, Currency char(3) NOT NULL, ExpiresAt datetime2 NOT NULL);
 CREATE TABLE booking.Reservation(Id uniqueidentifier PRIMARY KEY, CustomerId uniqueidentifier NOT NULL REFERENCES booking.Customer(Id),
   QuoteId uniqueidentifier NOT NULL UNIQUE REFERENCES booking.Quote(Id), RequestId uniqueidentifier NOT NULL,
   RoomId int NOT NULL REFERENCES booking.Room(Id), CheckIn date NOT NULL, CheckOut date NOT NULL, Guests int NOT NULL,
   Amount int NOT NULL, Currency char(3) NOT NULL, Status varchar(28) NOT NULL, ExpiresAt datetime2 NOT NULL,
   CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(), NextMessage int NOT NULL DEFAULT 0,
   UNIQUE(CustomerId,RequestId));
 CREATE INDEX IX_Reservation_Customer ON booking.Reservation(CustomerId,CreatedAt DESC);
 CREATE TABLE booking.Night(RoomId int NOT NULL REFERENCES booking.Room(Id), Night date NOT NULL,
   ReservationId uniqueidentifier NULL REFERENCES booking.Reservation(Id), ChannelRef nvarchar(80) NULL,
   PRIMARY KEY(RoomId,Night), CHECK((ReservationId IS NOT NULL AND ChannelRef IS NULL) OR (ReservationId IS NULL AND ChannelRef IS NOT NULL)));
 CREATE INDEX IX_Night_Reservation ON booking.Night(ReservationId) WHERE ReservationId IS NOT NULL;
 CREATE TABLE booking.ChannelRequest(RoomId int NOT NULL REFERENCES booking.Room(Id), ChannelRef nvarchar(80) NOT NULL, CheckIn date NOT NULL,
   CheckOut date NOT NULL, State varchar(16) NOT NULL, PRIMARY KEY(RoomId,ChannelRef));
 CREATE TABLE booking.PaymentJob(Id uniqueidentifier PRIMARY KEY, ReservationId uniqueidentifier NOT NULL REFERENCES booking.Reservation(Id),
   Operation varchar(12) NOT NULL CHECK(Operation IN('pay','refund','compensate','payout')), FromAccount bigint NOT NULL, ToAccount bigint NOT NULL,
   Amount int NOT NULL, Mode varchar(8) NOT NULL, State varchar(16) NOT NULL DEFAULT 'Queued',
   BankTransferId uniqueidentifier NULL, NextAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
   LeaseId uniqueidentifier NULL, LeaseUntil datetime2 NULL, Attempts int NOT NULL DEFAULT 0,
   UNIQUE(ReservationId,Operation));
 CREATE INDEX IX_PaymentJob_Queue ON booking.PaymentJob(State,NextAt,LeaseUntil);
 CREATE TABLE booking.Event(Id uniqueidentifier PRIMARY KEY DEFAULT NEWID(), Kind varchar(24) NOT NULL,
   ReservationId uniqueidentifier NULL REFERENCES booking.Reservation(Id), Payload nvarchar(max) NOT NULL, State varchar(12) NOT NULL DEFAULT 'Queued',
   Attempts int NOT NULL DEFAULT 0, CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
 CREATE INDEX IX_Event_Queue ON booking.Event(State,CreatedAt);
 CREATE UNIQUE INDEX IX_Event_BookingEmail ON booking.Event(ReservationId,Kind) WHERE ReservationId IS NOT NULL AND Kind='confirmation';
 CREATE TABLE booking.Mailbox(DeliveryKey uniqueidentifier PRIMARY KEY, ReservationId uniqueidentifier NOT NULL, DeliveredAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
 CREATE TABLE booking.Message(ReservationId uniqueidentifier NOT NULL REFERENCES booking.Reservation(Id), Sequence int NOT NULL,
   ClientKey uniqueidentifier NOT NULL, Text nvarchar(1000) NOT NULL, CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
   PRIMARY KEY(ReservationId,Sequence), UNIQUE(ReservationId,ClientKey));
 CREATE TABLE booking.Review(ReservationId uniqueidentifier PRIMARY KEY REFERENCES booking.Reservation(Id), Stars int NOT NULL CHECK(Stars BETWEEN 1 AND 5));
 CREATE TABLE booking.Rating(RoomId int PRIMARY KEY REFERENCES booking.Room(Id), RatingSum int NOT NULL, ReviewCount int NOT NULL);
 CREATE TABLE booking.ProcessedEvent(Id uniqueidentifier PRIMARY KEY, ProcessedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
 CREATE TABLE booking.HostLedger(Id bigint IDENTITY PRIMARY KEY, ReservationId uniqueidentifier NOT NULL REFERENCES booking.Reservation(Id),
   Kind varchar(20) NOT NULL, Amount int NOT NULL, CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(), UNIQUE(ReservationId,Kind));
 CREATE TABLE booking.RegionRequest(Id uniqueidentifier PRIMARY KEY, QuoteId uniqueidentifier NOT NULL REFERENCES booking.Quote(Id),
   Status varchar(16) NOT NULL, CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
 INSERT booking.Country(Code,Name) VALUES ('FI',N'Finland'),('PT',N'Portugal'),('SE',N'Sweden');
 INSERT booking.City(Id,CountryCode,Name) VALUES (1,'FI',N'Tampere'),(2,'FI',N'Helsinki'),(3,'PT',N'Lisbon'),(4,'SE',N'Stockholm');
 INSERT booking.Room(Id,CityId,Name,Price,Capacity) VALUES
 (101,1,N'Tammer Ranta',12000,2),(102,1,N'Pyynikki Loft',14000,4),(103,1,N'Pispala Studio',8500,2),
 (201,2,N'Katajanokka Courtyard',13000,2),(202,2,N'Kallio Loft',18000,4),
 (301,3,N'Alfama Balcony',11000,4),(302,3,N'Graça Studio',8000,2),
 (401,4,N'Södermalm Loft',14500,4),(402,4,N'Gamla Stan Guestroom',9500,2);
 INSERT booking.Room(Id,CityId,Name,Price,Capacity,IsFixture) VALUES (9000,1,N'Isolated scenario room',12000,4,1);
END
GO
IF COL_LENGTH('booking.Room','HostSubject') IS NULL
 ALTER TABLE booking.Room ADD HostSubject nvarchar(255) COLLATE Latin1_General_100_BIN2 NULL;
IF COL_LENGTH('booking.Room','HostedHostAccount') IS NULL
 ALTER TABLE booking.Room ADD HostedHostAccount bigint NULL;
GO
CREATE OR ALTER FUNCTION booking.DemoHostUsername(@subject nvarchar(255))
RETURNS nvarchar(10)
WITH SCHEMABINDING
AS
BEGIN
 RETURN CASE @subject COLLATE Latin1_General_100_BIN2
  WHEN N'42000000-0000-4000-8000-000000000001' THEN N'host1'
  WHEN N'42000000-0000-4000-8000-000000000002' THEN N'host2'
  WHEN N'42000000-0000-4000-8000-000000000003' THEN N'host3'
 END;
END;
GO
-- Demo city-centre coordinates, not individual listing geocodes.
IF COL_LENGTH('booking.City','Latitude') IS NULL
 ALTER TABLE booking.City ADD Latitude decimal(9,6) NULL,Longitude decimal(9,6) NULL;
GO
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('booking.City') AND name='CK_City_SearchCoordinates')
 ALTER TABLE booking.City ADD CONSTRAINT CK_City_SearchCoordinates CHECK(
  (Latitude IS NULL AND Longitude IS NULL) OR
  (Latitude IS NOT NULL AND Longitude IS NOT NULL AND Latitude BETWEEN -90 AND 90 AND Longitude BETWEEN -180 AND 180));
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('booking.City') AND name='IX_City_SearchCountry')
 CREATE INDEX IX_City_SearchCountry ON booking.City(CountryCode,Id) INCLUDE(Name,Latitude,Longitude);
GO
IF COL_LENGTH('booking.Customer','OidcSubject') IS NULL
BEGIN
 ALTER TABLE booking.Customer ALTER COLUMN BankAccount bigint NULL;
 ALTER TABLE booking.Customer ADD OidcSubject nvarchar(255) COLLATE Latin1_General_100_BIN2 NULL;
END;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('booking.Customer') AND name='UX_Customer_Oidc')
 CREATE UNIQUE INDEX UX_Customer_Oidc ON booking.Customer(OidcSubject) WHERE OidcSubject IS NOT NULL;
IF OBJECT_ID('booking.ProvisionJob','U') IS NULL
BEGIN
 CREATE TABLE booking.ProvisionJob(Id uniqueidentifier PRIMARY KEY REFERENCES booking.Customer(Id),
   NextAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(), LeaseId uniqueidentifier NULL, LeaseUntil datetime2 NULL,
   Attempts int NOT NULL DEFAULT 0, CompletedAt datetime2 NULL);
 CREATE INDEX IX_ProvisionJob_Queue ON booking.ProvisionJob(NextAt,LeaseUntil) WHERE CompletedAt IS NULL;
END;
GO
IF COL_LENGTH('booking.Reservation','PaymentMode') IS NULL
 ALTER TABLE booking.Reservation ADD PaymentMode varchar(8) NOT NULL CONSTRAINT DF_Reservation_PaymentMode DEFAULT 'bundled';
GO
IF COL_LENGTH('booking.Reservation','HostedPayee') IS NULL
 ALTER TABLE booking.Reservation ADD HostedPayee bigint NULL;
IF COL_LENGTH('booking.Reservation','CheckoutAt') IS NULL
 ALTER TABLE booking.Reservation ADD CheckoutAt datetime2(0) NULL;
GO
-- The date-only lab has a fixed 11:00 UTC checkout. Older rows use the same policy.
IF COL_LENGTH('booking.Reservation','PayoutEligibleAt') IS NULL
 ALTER TABLE booking.Reservation ADD PayoutEligibleAt AS
    DATEADD(minute,5,COALESCE(CheckoutAt,DATEADD(hour,11,CONVERT(datetime2(0),CheckOut)))) PERSISTED;
GO
IF COL_LENGTH('booking.PaymentJob','BankDispositionId') IS NULL
 ALTER TABLE booking.PaymentJob ADD BankDispositionId uniqueidentifier NULL;
IF COL_LENGTH('booking.PaymentJob','BankDispositionTransferId') IS NULL
 ALTER TABLE booking.PaymentJob ADD BankDispositionTransferId uniqueidentifier NULL;
GO
DECLARE @oldPaymentCheck sysname;
SELECT @oldPaymentCheck=name FROM sys.check_constraints
 WHERE parent_object_id=OBJECT_ID('booking.PaymentJob') AND definition LIKE '%Operation%' AND definition NOT LIKE '%hostpayout%';
IF @oldPaymentCheck IS NOT NULL
BEGIN
 DECLARE @drop nvarchar(300)=N'ALTER TABLE booking.PaymentJob DROP CONSTRAINT '+QUOTENAME(@oldPaymentCheck);
 EXEC sys.sp_executesql @drop;
END;
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('booking.PaymentJob') AND definition LIKE '%hostpayout%')
 ALTER TABLE booking.PaymentJob ADD CONSTRAINT CK_PaymentJob_Operation CHECK(Operation IN('pay','refund','compensate','payout','checkout','hostrefund','hostpayout'));
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('booking.PaymentJob') AND name='UX_PaymentJob_HostedDisposition')
 CREATE UNIQUE INDEX UX_PaymentJob_HostedDisposition ON booking.PaymentJob(ReservationId)
 WHERE Operation IN('hostrefund','hostpayout');
SET ANSI_NULLS ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;
IF EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('booking.Reservation') AND name='IX_Reservation_HostedPayout')
 DROP INDEX IX_Reservation_HostedPayout ON booking.Reservation;
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('booking.Reservation') AND name='IX_Reservation_HostedPayoutAt')
 CREATE INDEX IX_Reservation_HostedPayoutAt ON booking.Reservation(PaymentMode,Status,PayoutEligibleAt,Id)
 INCLUDE(RoomId,Amount,HostedPayee);
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('booking.Room') AND name='IX_Room_SearchCityCapacity')
 CREATE INDEX IX_Room_SearchCityCapacity ON booking.Room(CityId,Capacity,Id)
 INCLUDE(Name,Price,Currency,HostSubject) WHERE IsFixture=0;
-- The new covering city/capacity index replaces this redundant demo index.
IF EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('booking.Room') AND name='IX_Room_City_Capacity')
 DROP INDEX IX_Room_City_Capacity ON booking.Room;
GO
CREATE OR ALTER FUNCTION booking.Nights(@start date,@end date)
RETURNS TABLE AS RETURN
 SELECT DATEADD(day, CONVERT(int,value), @start) AS Night
 FROM GENERATE_SERIES(0,CASE WHEN DATEDIFF(day,@start,@end) BETWEEN 1 AND 30 THEN DATEDIFF(day,@start,@end)-1 ELSE -1 END,1);
GO


-- Apply metadata before installing the API procedures that reference these columns.
IF COL_LENGTH('booking.Room','PropertyType') IS NULL
 ALTER TABLE booking.Room ADD PropertyType varchar(9) NOT NULL
 CONSTRAINT DF_Room_PropertyType DEFAULT 'apartment'
 CONSTRAINT CK_Room_PropertyType CHECK(PropertyType IN('hotel','apartment'));
IF COL_LENGTH('booking.Room','IsScaleSample') IS NULL
 ALTER TABLE booking.Room ADD IsScaleSample bit NOT NULL CONSTRAINT DF_Room_IsScaleSample DEFAULT 0;
GO
IF OBJECT_ID('booking.CatalogSeed','U') IS NULL
 CREATE TABLE booking.CatalogSeed(SeedName varchar(60) NOT NULL PRIMARY KEY, AppliedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('booking.Room') AND name='IX_Room_CatalogType')
 CREATE INDEX IX_Room_CatalogType ON booking.Room(CityId,PropertyType,Capacity,Id)
 INCLUDE(Name,Price,Currency,HostSubject) WHERE IsFixture=0;
GO

-- The initial browser catalog reads only named demo listings, not the scale data.
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('booking.Room') AND name='IX_Room_BrowseCatalog')
 CREATE INDEX IX_Room_BrowseCatalog ON booking.Room(Name,Id)
 INCLUDE(CityId,Price,Currency,Capacity,HostSubject,PropertyType)
 WHERE IsFixture=0 AND IsScaleSample=0;
GO
