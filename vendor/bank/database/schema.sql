USE master;
GO
IF DB_ID('BankLab') IS NULL EXEC(N'CREATE DATABASE BankLab');
GO
IF DB_ID('RailLab') IS NULL EXEC(N'CREATE DATABASE RailLab');
GO
-- Init wrapper supplies only validated local credentials.
IF SUSER_ID('lab_bank') IS NULL CREATE LOGIN lab_bank WITH PASSWORD='$(BANK_APP_PASSWORD)', CHECK_POLICY=ON;
IF SUSER_ID('lab_rail') IS NULL CREATE LOGIN lab_rail WITH PASSWORD='$(RAIL_APP_PASSWORD)', CHECK_POLICY=ON;
GO
USE BankLab;
GO
IF USER_ID('lab_bank') IS NULL BEGIN
 CREATE USER lab_bank FOR LOGIN lab_bank;
 ALTER ROLE db_datareader ADD MEMBER lab_bank;
 ALTER ROLE db_datawriter ADD MEMBER lab_bank;
END;
GO
IF OBJECT_ID('dbo.Accounts','U') IS NULL BEGIN
 CREATE TABLE dbo.Accounts(
   Id varchar(16) NOT NULL PRIMARY KEY, Posted bigint NOT NULL, Reserved bigint NOT NULL DEFAULT 0,
   CHECK (Posted>=0 AND Reserved>=0 AND Reserved<=Posted)
 );
 INSERT dbo.Accounts(Id,Posted) VALUES ('alice',50000),('bob',20000);

 CREATE TABLE dbo.Transfers(
   Id uniqueidentifier NOT NULL PRIMARY KEY, RequestKey uniqueidentifier NOT NULL UNIQUE,
   Amount bigint NOT NULL CHECK(Amount BETWEEN 1 AND 100000000), Mode varchar(16) NOT NULL,
   State varchar(24) NOT NULL DEFAULT 'Pending',
   CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(), Deadline datetime2 NOT NULL,
   Restored bit NOT NULL DEFAULT 0,
   CHECK (State IN ('Pending','RestoredUnconfirmed','Settled','Rejected','Returned')),
   CHECK (Mode IN ('normal','late','reject'))
 );
 CREATE TABLE dbo.Outbox(
   TransferId uniqueidentifier NOT NULL PRIMARY KEY REFERENCES dbo.Transfers(Id),
   State varchar(16) NOT NULL DEFAULT 'Ready',
   LeaseUntil datetime2 NULL,
   CHECK (State IN ('Ready','Attempted','Final'))
 );
 CREATE TABLE dbo.Journal(
   Number bigint IDENTITY PRIMARY KEY,
   TransferId uniqueidentifier NOT NULL REFERENCES dbo.Transfers(Id),
   Kind varchar(24) NOT NULL, Debit varchar(48) NOT NULL,
   Credit varchar(48) NOT NULL, Amount bigint NOT NULL CHECK (Amount>0),
   RecordedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
   UNIQUE(TransferId, Kind), CHECK (Debit<>Credit)
 );
END;
GO
USE RailLab;
GO
IF USER_ID('lab_rail') IS NULL BEGIN
 CREATE USER lab_rail FOR LOGIN lab_rail;
 ALTER ROLE db_datareader ADD MEMBER lab_rail;
 ALTER ROLE db_datawriter ADD MEMBER lab_rail;
END;
GO
IF OBJECT_ID('dbo.Liquidity','U') IS NULL BEGIN
 CREATE TABLE dbo.Liquidity(Id char(1) NOT NULL PRIMARY KEY, Balance bigint NOT NULL CHECK(Balance>=0));
 INSERT dbo.Liquidity VALUES ('A',1000000),('B',1000000);
 CREATE TABLE dbo.Instructions(
   Id uniqueidentifier NOT NULL PRIMARY KEY, Amount bigint NOT NULL CHECK(Amount>0),
   Mode varchar(16) NOT NULL, Result varchar(12) NOT NULL, VisibleAfter datetime2 NOT NULL,
   Returned bit NOT NULL DEFAULT 0
 );
END;
GO
USE BankLab;
GO
IF COL_LENGTH('dbo.Accounts','AccountNumber') IS NULL BEGIN
 ALTER TABLE dbo.Accounts ADD AccountNumber bigint NULL, CustomerName nvarchar(80) NULL, BankSide char(1) NULL;
END;
GO
IF COLUMNPROPERTY(OBJECT_ID('dbo.Accounts'),'AccountNumber','AllowsNull')=1 BEGIN
 UPDATE dbo.Accounts SET AccountNumber=CASE WHEN Id='alice' THEN 100000000001 ELSE 200000000001 END,
  CustomerName=CASE WHEN Id='alice' THEN N'Alice' ELSE N'Bob' END,
  BankSide=CASE WHEN Id='alice' THEN 'A' ELSE 'B' END WHERE AccountNumber IS NULL;
 ALTER TABLE dbo.Accounts ALTER COLUMN AccountNumber bigint NOT NULL;
 ALTER TABLE dbo.Accounts ALTER COLUMN CustomerName nvarchar(80) NOT NULL;
 ALTER TABLE dbo.Accounts ALTER COLUMN BankSide char(1) NOT NULL;
 ALTER TABLE dbo.Accounts ADD CONSTRAINT UQ_Accounts_Number UNIQUE(AccountNumber);
 ALTER TABLE dbo.Accounts ADD CONSTRAINT CK_Accounts_Bank CHECK(BankSide IN ('A','B'));
END;
GO
IF COL_LENGTH('dbo.Transfers','FromId') IS NULL BEGIN
 ALTER TABLE dbo.Transfers ADD FromId varchar(16) NOT NULL CONSTRAINT DF_Transfers_From DEFAULT 'alice',
  ToId varchar(16) NOT NULL CONSTRAINT DF_Transfers_To DEFAULT 'bob';
END;
GO
IF OBJECT_ID('dbo.FK_Transfer_From','F') IS NULL BEGIN
 ALTER TABLE dbo.Transfers ADD CONSTRAINT FK_Transfer_From FOREIGN KEY(FromId) REFERENCES dbo.Accounts(Id);
 ALTER TABLE dbo.Transfers ADD CONSTRAINT FK_Transfer_To FOREIGN KEY(ToId) REFERENCES dbo.Accounts(Id);
 ALTER TABLE dbo.Transfers ADD CONSTRAINT CK_Transfers_DifferentAccounts CHECK(FromId<>ToId);
END;
GO
IF OBJECT_ID('dbo.AccountNumberSequence','SO') IS NULL
 EXEC(N'CREATE SEQUENCE dbo.AccountNumberSequence AS bigint START WITH 300000000001 INCREMENT BY 1 MAXVALUE 999999999999 NO CYCLE');
IF NOT EXISTS(SELECT 1 FROM sys.database_permissions WHERE major_id=OBJECT_ID('dbo.AccountNumberSequence') AND grantee_principal_id=USER_ID('lab_bank') AND permission_name='UPDATE')
 GRANT UPDATE ON OBJECT::dbo.AccountNumberSequence TO lab_bank;
GO
USE RailLab;
GO
IF COL_LENGTH('dbo.Instructions','FromBank') IS NULL
 ALTER TABLE dbo.Instructions ADD FromBank char(1) NOT NULL CONSTRAINT DF_Rail_From DEFAULT 'A',
 ToBank char(1) NOT NULL CONSTRAINT DF_Rail_To DEFAULT 'B';
GO
USE BankLab;
GO
IF COL_LENGTH('dbo.Outbox','CheckAfter') IS NULL
 ALTER TABLE dbo.Outbox ADD CheckAfter datetime2 NULL;
GO
IF COL_LENGTH('dbo.Outbox','CheckToken') IS NULL BEGIN
 BEGIN TRANSACTION;
 ALTER TABLE dbo.Outbox ADD CheckToken uniqueidentifier NULL;
 ALTER TABLE dbo.Outbox ADD CONSTRAINT DF_Outbox_CheckAfter DEFAULT SYSUTCDATETIME() FOR CheckAfter;
 UPDATE o SET CheckAfter=SYSUTCDATETIME()
 FROM dbo.Outbox o JOIN dbo.Transfers p ON p.Id=o.TransferId
 WHERE p.State='Pending' OR (p.State='RestoredUnconfirmed' AND o.State<>'Final')
   OR (p.State='Settled' AND p.CreatedAt>DATEADD(day,-1,SYSUTCDATETIME()));
 COMMIT;
END;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.Outbox') AND name='IX_Outbox_Due')
 CREATE INDEX IX_Outbox_Due ON dbo.Outbox(CheckAfter,TransferId);
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.Transfers') AND name='IX_Transfers_Deadline')
 CREATE INDEX IX_Transfers_Deadline ON dbo.Transfers(State,Deadline,Id);
GO

USE BankLab;
GO
IF COL_LENGTH('dbo.Accounts','ProvisionRequest') IS NULL
BEGIN
 ALTER TABLE dbo.Accounts ADD ProvisionRequest uniqueidentifier NULL;
 ALTER TABLE dbo.Accounts ADD BookingServiceOwned bit NOT NULL DEFAULT 0;
END
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.Accounts') AND name='UX_Accounts_ProvisionRequest')
 CREATE UNIQUE INDEX UX_Accounts_ProvisionRequest ON dbo.Accounts(ProvisionRequest) WHERE ProvisionRequest IS NOT NULL;
UPDATE dbo.Accounts SET BookingServiceOwned=1 WHERE AccountNumber IN(100000000001,200000000001);
GO
