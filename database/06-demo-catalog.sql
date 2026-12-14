USE BookingLab;
GO
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRAN;
DECLARE @seedLock int;
EXEC @seedLock=sys.sp_getapplock @Resource='booking.catalog.seed', @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=30000;
IF @seedLock<0 THROW 51440,'Could not claim catalog seed lock.',1;
IF EXISTS(SELECT 1 FROM booking.CatalogSeed WHERE SeedName='base-v1') BEGIN COMMIT; RETURN; END;

-- This catalog is additive on an existing volume. Bundled HostAccount remains the
-- existing BookingLab merchant; only hosted settings refer to the standalone Bank Lab.
DECLARE @country table (Code char(2) PRIMARY KEY, Name nvarchar(60) NOT NULL);
INSERT @country(Code,Name) VALUES
 ('FI',N'Finland'),('PT',N'Portugal'),('SE',N'Sweden'),('NO',N'Norway'),('DK',N'Denmark'),
 ('EE',N'Estonia'),('DE',N'Germany'),('FR',N'France'),('ES',N'Spain'),('IT',N'Italy'),
 ('NL',N'Netherlands'),('AT',N'Austria'),('CZ',N'Czechia'),('IE',N'Ireland'),('GB',N'United Kingdom'),
 ('GR',N'Greece'),('IS',N'Iceland');
INSERT booking.Country(Code,Name)
 SELECT s.Code,s.Name FROM @country s
 WHERE NOT EXISTS (SELECT 1 FROM booking.Country t WHERE t.Code=s.Code);

DECLARE @city table (Id int PRIMARY KEY, CountryCode char(2) NOT NULL, Name nvarchar(80) NOT NULL);
INSERT @city(Id,CountryCode,Name) VALUES
 (1,'FI',N'Tampere'),(2,'FI',N'Helsinki'),(3,'PT',N'Lisbon'),(4,'SE',N'Stockholm'),
 (5,'FI',N'Turku'),(6,'PT',N'Porto'),(7,'SE',N'Gothenburg'),(8,'NO',N'Oslo'),
 (9,'DK',N'Copenhagen'),(10,'EE',N'Tallinn'),(11,'DE',N'Berlin'),(12,'FR',N'Paris'),
 (13,'ES',N'Barcelona'),(14,'IT',N'Rome'),(15,'NL',N'Amsterdam'),(16,'AT',N'Vienna'),
 (17,'CZ',N'Prague'),(18,'IE',N'Dublin'),(19,'GB',N'Edinburgh'),(20,'GR',N'Athens'),
 (21,'IS',N'Reykjavík');
INSERT booking.City(Id,CountryCode,Name)
 SELECT s.Id,s.CountryCode,s.Name FROM @city s
 WHERE NOT EXISTS (SELECT 1 FROM booking.City t WHERE t.Id=s.Id);

-- Approximate public city centres for the demo, not listing positions. Multiple
-- rooms in one city deliberately share the same distance. No external lookup.
UPDATE c SET Latitude=g.Latitude,Longitude=g.Longitude
 FROM booking.City c JOIN (VALUES
 (1,61.4981,23.7608),(2,60.1699,24.9384),(3,38.7223,-9.1393),(4,59.3293,18.0686),
 (5,60.4518,22.2666),(6,41.1579,-8.6291),(7,57.7089,11.9746),(8,59.9139,10.7522),
 (9,55.6761,12.5683),(10,59.4370,24.7536),(11,52.5200,13.4050),(12,48.8566,2.3522),
 (13,41.3851,2.1734),(14,41.9028,12.4964),(15,52.3676,4.9041),(16,48.2082,16.3738),
 (17,50.0755,14.4378),(18,53.3498,-6.2603),(19,55.9533,-3.1883),(20,37.9838,23.7275),
 (21,64.1466,-21.9426)
 ) g(Id,Latitude,Longitude) ON c.Id=g.Id
 WHERE c.Latitude IS NULL AND c.Longitude IS NULL;

DECLARE @host table
 (HostNumber int PRIMARY KEY, Subject nvarchar(255) COLLATE Latin1_General_100_BIN2 NOT NULL, BankAccount bigint NOT NULL);
INSERT @host(HostNumber,Subject,BankAccount) VALUES
 (1,N'42000000-0000-4000-8000-000000000001',299999999781),
 (2,N'42000000-0000-4000-8000-000000000002',299999999782),
 (3,N'42000000-0000-4000-8000-000000000003',299999999783);

-- EUR cents per night in both payment modes, even for samples outside the euro area.
DECLARE @apartment table
 (Id int PRIMARY KEY, CityId int NOT NULL, Name nvarchar(120) NOT NULL,
  Price int NOT NULL, Capacity int NOT NULL, HostNumber int NOT NULL);
INSERT @apartment(Id,CityId,Name,Price,Capacity,HostNumber) VALUES
 (101,1,N'Tammer Ranta',12000,2,1),(102,1,N'Pyynikki Loft',14000,4,2),(103,1,N'Pispala Studio',8500,2,3),
 (201,2,N'Katajanokka Courtyard',13000,2,2),(202,2,N'Kallio Loft',18000,4,3),(203,2,N'Töölö Family Flat',16400,5,1),
 (301,3,N'Alfama Balcony',11000,4,3),(302,3,N'Graça Studio',8000,2,1),(303,3,N'Estrela Garden Apartment',12900,4,2),
 (401,4,N'Södermalm Loft',14500,4,1),(402,4,N'Gamla Stan Guestroom',9500,2,2),(403,4,N'Kungsholmen Waterfront Flat',18400,5,3),
 (501,5,N'Aurajoki Riverside Apartment',10400,4,2),(502,5,N'Port Arthur Timber Studio',7800,2,3),(503,5,N'Kakola Courtyard Loft',13800,6,1),
 (601,6,N'Ribeira Balcony Flat',12100,4,3),(602,6,N'Bonfim Tiled Studio',7600,2,1),(603,6,N'Foz Terrace Apartment',14300,5,2),
 (701,7,N'Haga Attic Apartment',12300,4,1),(702,7,N'Majorna Corner Studio',8800,2,2),(703,7,N'Eriksberg Harbour Flat',15600,5,3),
 (801,8,N'Grünerløkka Urban Flat',14100,4,2),(802,8,N'Sagene Studio',11200,2,3),(803,8,N'Frogner Family Apartment',18500,6,1),
 (901,9,N'Nørrebro Corner Apartment',14700,4,3),(902,9,N'Christianshavn Canal Studio',12800,2,1),(903,9,N'Østerbro Family Flat',20400,6,2),
 (1001,10,N'Kalamaja Wood House Flat',9200,4,1),(1002,10,N'Old Town Stone Studio',8100,2,2),(1003,10,N'Kadriorg Garden Apartment',12900,5,3),
 (1101,11,N'Kreuzberg Courtyard Flat',13800,4,2),(1102,11,N'Neukölln Studio',9200,2,3),(1103,11,N'Prenzlauer Berg Family Flat',17300,6,1),
 (1201,12,N'Canal Saint-Martin Apartment',17900,4,3),(1202,12,N'Montmartre Studio',12300,2,1),(1203,12,N'Batignolles Family Duplex',23000,6,2),
 (1301,13,N'Gràcia Balcony Flat',15800,4,1),(1302,13,N'Poblenou Studio',10800,2,2),(1303,13,N'Eixample Family Apartment',19800,6,3),
 (1401,14,N'Trastevere Corner Flat',14500,4,2),(1402,14,N'Monti Brick Studio',10400,2,3),(1403,14,N'Prati Terrace Apartment',17200,6,1),
 (1501,15,N'Jordaan Canal Apartment',20100,4,3),(1502,15,N'De Pijp Studio',13500,2,1),(1503,15,N'Oost Family Flat',24800,6,2),
 (1601,16,N'Leopoldstadt Park Apartment',14100,4,1),(1602,16,N'Neubau Studio',9500,2,2),(1603,16,N'Wieden Family Loft',17600,6,3),
 (1701,17,N'Vinohrady Bay-window Flat',10500,4,2),(1702,17,N'Karlín Studio',7400,2,3),(1703,17,N'Malá Strana Family Apartment',14300,6,1),
 (1801,18,N'Portobello Canal Flat',16300,4,3),(1802,18,N'Stoneybatter Studio',11700,2,1),(1803,18,N'Sandymount Family Apartment',19900,6,2),
 (1901,19,N'Leith Shore Apartment',15100,4,1),(1902,19,N'Stockbridge Studio',10900,2,2),(1903,19,N'Morningside Family Flat',19000,6,3),
 (2001,20,N'Koukaki Sunlit Apartment',9700,4,2),(2002,20,N'Pangrati Studio',7200,2,3),(2003,20,N'Mets Terrace Flat',12600,5,1),
 (2101,21,N'Vesturbær Apartment',16000,4,3),(2102,21,N'Skólavörðuholt Studio',12800,2,1),(2103,21,N'Laugardalur Family Flat',21200,6,2),
 (9000,1,N'Isolated scenario room',12000,4,1);

INSERT booking.Room(Id,CityId,Name,Price,Capacity,IsFixture,HostSubject,HostedHostAccount)
 SELECT s.Id,s.CityId,s.Name,s.Price,s.Capacity,IIF(s.Id=9000,1,0),h.Subject,h.BankAccount
 FROM @apartment s JOIN @host h ON h.HostNumber=s.HostNumber
 WHERE NOT EXISTS (SELECT 1 FROM booking.Room t WHERE t.Id=s.Id);

-- Backfill the legacy fixtures only. Do not overwrite any existing owner,
-- nightly price, or pending reservation when applying this seed again.
UPDATE t SET HostSubject=COALESCE(t.HostSubject,h.Subject),
 HostedHostAccount=COALESCE(t.HostedHostAccount,h.BankAccount)
 FROM booking.Room t JOIN @apartment s ON t.Id=s.Id AND t.CityId=s.CityId
 JOIN @host h ON h.HostNumber=s.HostNumber
 WHERE (t.HostSubject IS NULL OR t.HostSubject=h.Subject)
    AND (t.HostedHostAccount IS NULL OR t.HostedHostAccount=h.BankAccount)
    AND (t.HostSubject IS NULL OR t.HostedHostAccount IS NULL);

INSERT booking.CatalogSeed(SeedName) VALUES('base-v1');
COMMIT;
GO
