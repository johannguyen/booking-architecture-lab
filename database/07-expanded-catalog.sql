USE BookingLab;
GO
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRAN;
DECLARE @seedLock int;
EXEC @seedLock=sys.sp_getapplock @Resource='booking.catalog.seed', @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=30000;
IF @seedLock<0 THROW 51440,'Could not claim catalog seed lock.',1;
IF EXISTS(SELECT 1 FROM booking.CatalogSeed WHERE SeedName='expanded-demo-v1') BEGIN COMMIT; RETURN; END;

DECLARE @countries TABLE(Code char(2) PRIMARY KEY,Name nvarchar(60) NOT NULL);
INSERT @countries VALUES
 ('BE',N'Belgium'),
 ('CH',N'Switzerland'),
 ('PL',N'Poland'),
 ('HU',N'Hungary'),
 ('SI',N'Slovenia'),
 ('HR',N'Croatia'),
 ('RO',N'Romania'),
 ('LT',N'Lithuania'),
 ('LV',N'Latvia'),
 ('TR',N'Türkiye'),
 ('US',N'United States'),
 ('CA',N'Canada'),
 ('MX',N'Mexico'),
 ('BR',N'Brazil'),
 ('AR',N'Argentina'),
 ('CL',N'Chile'),
 ('PE',N'Peru'),
 ('ZA',N'South Africa'),
 ('MA',N'Morocco'),
 ('EG',N'Egypt'),
 ('AE',N'United Arab Emirates'),
 ('IN',N'India'),
 ('JP',N'Japan'),
 ('KR',N'South Korea'),
 ('VN',N'Vietnam'),
 ('TH',N'Thailand'),
 ('SG',N'Singapore'),
 ('MY',N'Malaysia'),
 ('ID',N'Indonesia'),
 ('AU',N'Australia'),
 ('NZ',N'New Zealand');
INSERT booking.Country(Code,Name)
 SELECT s.Code,s.Name FROM @countries s WHERE NOT EXISTS(SELECT 1 FROM booking.Country t WHERE t.Code=s.Code);

-- City centres are approximate. All property names and financial data below are fictional.
DECLARE @cities TABLE(Id int PRIMARY KEY,CountryCode char(2) NOT NULL,Name nvarchar(80) NOT NULL,
 Latitude decimal(9,6) NOT NULL,Longitude decimal(9,6) NOT NULL);
INSERT @cities VALUES
 (22,'FI',N'Oulu',65.01,25.47),
 (23,'FI',N'Rovaniemi',66.5,25.73),
 (24,'FI',N'Jyväskylä',62.24,25.75),
 (25,'PT',N'Faro',37.02,-7.93),
 (26,'PT',N'Braga',41.55,-8.43),
 (27,'SE',N'Malmö',55.6,13),
 (28,'SE',N'Uppsala',59.86,17.64),
 (29,'NO',N'Bergen',60.39,5.32),
 (30,'NO',N'Tromsø',69.65,18.96),
 (31,'DK',N'Aarhus',56.16,10.2),
 (32,'DK',N'Odense',55.4,10.39),
 (33,'DE',N'Munich',48.14,11.58),
 (34,'DE',N'Hamburg',53.55,9.99),
 (35,'DE',N'Cologne',50.94,6.96),
 (36,'FR',N'Lyon',45.76,4.84),
 (37,'FR',N'Nice',43.71,7.26),
 (38,'FR',N'Bordeaux',44.84,-0.58),
 (39,'ES',N'Madrid',40.42,-3.7),
 (40,'ES',N'Valencia',39.47,-0.38),
 (41,'ES',N'Seville',37.39,-5.98),
 (42,'IT',N'Milan',45.46,9.19),
 (43,'IT',N'Florence',43.77,11.26),
 (44,'IT',N'Naples',40.85,14.27),
 (45,'NL',N'Rotterdam',51.92,4.48),
 (46,'NL',N'Utrecht',52.09,5.12),
 (47,'AT',N'Salzburg',47.81,13.04),
 (48,'IE',N'Cork',51.9,-8.47),
 (49,'GB',N'London',51.51,-0.13),
 (50,'GB',N'Manchester',53.48,-2.24),
 (51,'GB',N'Bristol',51.45,-2.59),
 (52,'GR',N'Thessaloniki',40.64,22.94),
 (53,'BE',N'Brussels',50.85,4.35),
 (54,'BE',N'Bruges',51.21,3.22),
 (55,'CH',N'Zürich',47.38,8.54),
 (56,'CH',N'Geneva',46.2,6.15),
 (57,'PL',N'Warsaw',52.23,21.01),
 (58,'PL',N'Kraków',50.06,19.94),
 (59,'HU',N'Budapest',47.5,19.04),
 (60,'SI',N'Ljubljana',46.05,14.51),
 (61,'HR',N'Split',43.51,16.44),
 (62,'HR',N'Zagreb',45.81,15.98),
 (63,'RO',N'Bucharest',44.43,26.1),
 (64,'LT',N'Vilnius',54.69,25.28),
 (65,'LV',N'Riga',56.95,24.11),
 (66,'TR',N'Istanbul',41.01,28.98),
 (67,'TR',N'İzmir',38.42,27.14),
 (68,'US',N'New York',40.71,-74.01),
 (69,'US',N'Chicago',41.88,-87.63),
 (70,'US',N'San Francisco',37.77,-122.42),
 (71,'US',N'Seattle',47.61,-122.33),
 (72,'CA',N'Toronto',43.65,-79.38),
 (73,'CA',N'Vancouver',49.28,-123.12),
 (74,'CA',N'Montréal',45.5,-73.57),
 (75,'MX',N'Mexico City',19.43,-99.13),
 (76,'MX',N'Guadalajara',20.67,-103.35),
 (77,'BR',N'São Paulo',-23.55,-46.63),
 (78,'BR',N'Rio de Janeiro',-22.91,-43.17),
 (79,'AR',N'Buenos Aires',-34.6,-58.38),
 (80,'CL',N'Santiago',-33.45,-70.67),
 (81,'PE',N'Lima',-12.05,-77.04),
 (82,'ZA',N'Cape Town',-33.93,18.42),
 (83,'MA',N'Marrakesh',31.63,-8.01),
 (84,'EG',N'Cairo',30.04,31.24),
 (85,'AE',N'Dubai',25.2,55.27),
 (86,'IN',N'Mumbai',19.08,72.88),
 (87,'IN',N'Bengaluru',12.97,77.59),
 (88,'JP',N'Tokyo',35.68,139.76),
 (89,'JP',N'Kyoto',35.01,135.77),
 (90,'JP',N'Osaka',34.69,135.5),
 (91,'KR',N'Seoul',37.57,126.98),
 (92,'KR',N'Busan',35.18,129.08),
 (93,'VN',N'Hanoi',21.03,105.85),
 (94,'VN',N'Ho Chi Minh City',10.82,106.63),
 (95,'VN',N'Da Nang',16.06,108.2),
 (96,'TH',N'Bangkok',13.76,100.5),
 (97,'TH',N'Chiang Mai',18.79,98.99),
 (98,'SG',N'Singapore',1.35,103.82),
 (99,'MY',N'Kuala Lumpur',3.14,101.69),
 (100,'ID',N'Jakarta',-6.21,106.85),
 (101,'ID',N'Denpasar',-8.65,115.22),
 (102,'AU',N'Sydney',-33.87,151.21),
 (103,'AU',N'Melbourne',-37.81,144.96),
 (104,'AU',N'Brisbane',-27.47,153.03),
 (105,'NZ',N'Auckland',-36.85,174.76),
 (106,'NZ',N'Wellington',-41.29,174.78);
INSERT booking.City(Id,CountryCode,Name,Latitude,Longitude)
 SELECT s.Id,s.CountryCode,s.Name,s.Latitude,s.Longitude FROM @cities s
 WHERE NOT EXISTS(SELECT 1 FROM booking.City t WHERE t.Id=s.Id);

DECLARE @styles TABLE(Slot int PRIMARY KEY,Kind varchar(9) NOT NULL,Label nvarchar(26) NOT NULL,Capacity int NOT NULL,Base int NOT NULL);
INSERT @styles VALUES
 (1,'hotel',N'Courtyard Hotel',2,6400),(2,'hotel',N'Central Hotel',2,8300),
 (3,'hotel',N'Park Hotel',3,9700),(4,'hotel',N'Garden Hotel',4,12000),
 (5,'hotel',N'Riverside Hotel',4,13900),(6,'hotel',N'Station Hotel',2,5600),
 (7,'hotel',N'Gallery Hotel',5,15800),(8,'hotel',N'Terrace Hotel',6,19500),
 (9,'hotel',N'Skyline Hotel',8,28000),(10,'apartment',N'Central Studio',1,4600),
 (11,'apartment',N'Courtyard Apartment',2,7100),(12,'apartment',N'Market Loft',3,8500),
 (13,'apartment',N'Garden Flat',4,10100),(14,'apartment',N'Family Apartment',5,12300),
 (15,'apartment',N'Parkside Duplex',6,15100),(16,'apartment',N'Harbour Apartment',8,18600),
 (17,'apartment',N'Terrace Penthouse',10,24400),(18,'apartment',N'Grand Apartment',12,33000);
DECLARE @hosts TABLE(Number int PRIMARY KEY,Subject nvarchar(255) NOT NULL,Account bigint NOT NULL);
INSERT @hosts VALUES
 (1,N'42000000-0000-4000-8000-000000000001',299999999781),
 (2,N'42000000-0000-4000-8000-000000000002',299999999782),
 (3,N'42000000-0000-4000-8000-000000000003',299999999783);
DECLARE @inserted TABLE(Id int PRIMARY KEY);
INSERT booking.Room(Id,CityId,Name,Price,Capacity,HostSubject,HostedHostAccount,PropertyType)
 OUTPUT inserted.Id INTO @inserted
 SELECT 100000+c.Id*100+s.Slot,c.Id,CONCAT(c.Name,N' ',s.Label),
  s.Base+(c.Id*113+s.Slot*179)%4800,s.Capacity,h.Subject,h.Account,s.Kind
 FROM @cities c CROSS JOIN @styles s JOIN @hosts h ON h.Number=1+(c.Id+s.Slot)%3
 WHERE NOT EXISTS(SELECT 1 FROM booking.Room r WHERE r.Id=100000+c.Id*100+s.Slot);

-- Synthetic review aggregates for the new listings only; leave some unrated.
INSERT booking.Rating(RoomId,RatingSum,ReviewCount)
 SELECT Id,(30+(Id*7)%21)*(1+Id%8),10*(1+Id%8)
 FROM @inserted WHERE Id%7<>0;
-- A diverse set of dates is created once relative to initial seeding. Real bookings
-- and all subsequent availability changes continue through the normal workflow.
INSERT booking.Night(RoomId,Night,ChannelRef)
 SELECT i.Id,DATEADD(day,1+(i.Id%7)+d.DayOffset,CONVERT(date,SYSUTCDATETIME())), N'catalog-demo-v1'
 FROM @inserted i CROSS JOIN (VALUES(0),(1),(6),(7)) d(DayOffset)
 WHERE i.Id%5=0;
INSERT booking.CatalogSeed(SeedName) VALUES('expanded-demo-v1');
COMMIT;
GO
