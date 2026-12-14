USE BookingLab;
GO
CREATE OR ALTER PROCEDURE booking.ProjectPrice @room int,@night date,@price int,@version bigint
AS
BEGIN
 SET NOCOUNT ON;
 UPDATE booking.PriceProjection WITH(UPDLOCK,HOLDLOCK) SET Price=@price,Version=@version
 WHERE RoomId=@room AND Night=@night AND Version<@version;
 IF @@ROWCOUNT=0 AND NOT EXISTS(SELECT 1 FROM booking.PriceProjection WITH(UPDLOCK,HOLDLOCK) WHERE RoomId=@room AND Night=@night)
   INSERT booking.PriceProjection VALUES(@room,@night,@price,@version);
END;
GO
CREATE OR ALTER PROCEDURE booking.Work @action nvarchar(32),@payload nvarchar(max)
AS
BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON;
 -- Read-only indexing snapshot: deliberately exclude customer, host, booking and payment data.
 IF @action='searchCatalog'
 BEGIN
  SELECT 200 AS StatusCode, (SELECT
   JSON_QUERY((SELECT Code AS code,Name AS name FROM booking.Country ORDER BY Code FOR JSON PATH)) AS countries,
   JSON_QUERY((SELECT Id AS id,Name AS name,CountryCode AS countryCode FROM booking.City ORDER BY Id FOR JSON PATH)) AS cities,
   JSON_QUERY((SELECT Id AS id,Name AS name,CityId AS cityId FROM booking.Room WHERE IsFixture=0 ORDER BY Id FOR JSON PATH)) AS rooms
   FOR JSON PATH,WITHOUT_ARRAY_WRAPPER) AS Body;
  RETURN;
 END;
 DECLARE @now datetime2=SYSUTCDATETIME(),@body nvarchar(max)=N'{}',@code int=200,@id uniqueidentifier,@rid uniqueidentifier,
  @bank uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.bankTransferId')),
  @lease uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.leaseId')),
  @disposition uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.bankDispositionId')),
  @dispositionTransfer uniqueidentifier=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.bankDispositionTransferId')),
  @boundDisposition uniqueidentifier,@boundDispositionTransfer uniqueidentifier,
  @reported varchar(20)=JSON_VALUE(@payload,'$.state'),@op varchar(12),@prior varchar(16),@rs varchar(28),@amount int,@payer bigint,@merchant bigint;
 BEGIN TRY
 BEGIN TRAN;
 IF @action='claimAccounts'
 BEGIN
  DECLARE @profiles TABLE(id uniqueidentifier,leaseId uniqueidentifier);
  ;WITH due AS (SELECT TOP(4) * FROM booking.ProvisionJob WITH(UPDLOCK,READPAST,ROWLOCK)
   WHERE CompletedAt IS NULL AND NextAt<=@now AND (LeaseUntil IS NULL OR LeaseUntil<=@now) ORDER BY NextAt,Id)
  UPDATE due SET LeaseId=NEWID(),LeaseUntil=DATEADD(second,90,@now),Attempts=Attempts+1
  OUTPUT inserted.Id,inserted.LeaseId INTO @profiles;
  SET @body=(SELECT p.id,p.leaseId,c.Name AS name FROM @profiles p JOIN booking.Customer c ON c.Id=p.id FOR JSON PATH);
 END
 ELSE IF @action='applyAccount'
 BEGIN
  SET @id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.id'));
  DECLARE @accountNumber bigint=TRY_CONVERT(bigint,JSON_VALUE(@payload,'$.bankAccount'));
  IF EXISTS(SELECT 1 FROM booking.ProvisionJob WITH(UPDLOCK) WHERE Id=@id AND LeaseId=@lease AND CompletedAt IS NULL)
  BEGIN
   IF @accountNumber>0 AND @accountNumber<>100000000001
   BEGIN
    UPDATE booking.Customer SET BankAccount=@accountNumber WHERE Id=@id AND BankAccount IS NULL;
    UPDATE booking.ProvisionJob SET CompletedAt=@now,LeaseId=NULL,LeaseUntil=NULL WHERE Id=@id;
   END
   ELSE UPDATE booking.ProvisionJob SET NextAt=DATEADD(second,4,@now),LeaseId=NULL,LeaseUntil=NULL WHERE Id=@id;
  END
 END
 ELSE IF @action='claim'
 BEGIN
  DECLARE @batch TABLE(id uniqueidentifier, amount int, fromAccount bigint, toAccount bigint, mode varchar(8),
     operation varchar(12), bankTransferId uniqueidentifier, leaseId uniqueidentifier,reservationId uniqueidentifier,bankDispositionId uniqueidentifier);
  ;WITH due AS (SELECT TOP(8) * FROM booking.PaymentJob WITH(UPDLOCK,READPAST,ROWLOCK)
   WHERE State IN('Queued','Unknown','AwaitingApproval','Pending') AND NextAt<=@now AND (LeaseUntil IS NULL OR LeaseUntil<=@now)
   ORDER BY NextAt,Id)
  UPDATE due SET LeaseId=NEWID(), LeaseUntil=DATEADD(second,90,@now), Attempts=Attempts+1
  OUTPUT inserted.Id,inserted.Amount,inserted.FromAccount,inserted.ToAccount,inserted.Mode,inserted.Operation,inserted.BankTransferId,inserted.LeaseId,inserted.ReservationId,inserted.BankDispositionId INTO @batch;
  SET @body=(SELECT * FROM @batch FOR JSON PATH);
 END
 ELSE IF @action='apply'
 BEGIN
  SET @id=TRY_CONVERT(uniqueidentifier,JSON_VALUE(@payload,'$.id'));
  -- Resolve the immutable reservation ID first; all competing writes lock reservation before jobs.
  SELECT @rid=ReservationId FROM booking.PaymentJob WHERE Id=@id;
  IF @rid IS NOT NULL SELECT @rs=Status FROM booking.Reservation WITH(UPDLOCK) WHERE Id=@rid;
  SELECT @prior=State,@op=Operation,@amount=Amount,@payer=FromAccount,@merchant=ToAccount,
   @boundDisposition=BankDispositionId,@boundDispositionTransfer=BankDispositionTransferId
   FROM booking.PaymentJob WITH(UPDLOCK) WHERE Id=@id AND LeaseId=@lease;
  IF @rid IS NOT NULL AND @prior NOT IN('Settled','Rejected','Expired','Returned')
  BEGIN
   SET @reported=CASE WHEN @reported IN('Settled','Rejected','Expired','Returned','Pending','AwaitingApproval') THEN @reported ELSE 'Unknown' END;
   IF @op IN('hostrefund','hostpayout') AND
     ((@boundDisposition IS NOT NULL AND @disposition IS NOT NULL AND @disposition<>@boundDisposition)
      OR (@boundDispositionTransfer IS NOT NULL AND @dispositionTransfer IS NOT NULL AND @dispositionTransfer<>@boundDispositionTransfer)
      OR (@reported IN('Settled','Rejected','Returned') AND (@disposition IS NULL OR @dispositionTransfer IS NULL)))
   BEGIN
    SET @reported='Unknown'; SET @disposition=NULL; SET @dispositionTransfer=NULL;
   END;
   UPDATE booking.PaymentJob SET State=@reported,BankTransferId=CASE WHEN @op IN('hostrefund','hostpayout') THEN BankTransferId ELSE COALESCE(@bank,BankTransferId) END,
    BankDispositionId=COALESCE(BankDispositionId,@disposition),
    BankDispositionTransferId=COALESCE(BankDispositionTransferId,@dispositionTransfer),
    NextAt=DATEADD(second,IIF(Attempts>12,30,2),@now),LeaseId=NULL,LeaseUntil=NULL WHERE Id=@id;
   IF @op='checkout' AND @rs='PendingPayment'
   BEGIN
    IF @reported='Settled'
    BEGIN
     IF EXISTS(SELECT 1 FROM booking.Reservation r WHERE r.Id=@rid AND
       (SELECT COUNT(*) FROM booking.Night n WHERE n.ReservationId=r.Id)=DATEDIFF(day,r.CheckIn,r.CheckOut))
     BEGIN
      UPDATE booking.Reservation SET Status='Confirmed' WHERE Id=@rid;
      INSERT booking.HostLedger(ReservationId,Kind,Amount) VALUES(@rid,'earned',@amount);
      INSERT booking.Event(Kind,ReservationId,Payload) VALUES('confirmation',@rid,N'{}');
     END
     ELSE UPDATE booking.Reservation SET Status='PaymentReview' WHERE Id=@rid;
    END
    ELSE IF @reported IN('Rejected','Expired','Returned')
    BEGIN
     UPDATE booking.Reservation SET Status=IIF(@reported='Expired','Expired','Declined') WHERE Id=@rid;
     DELETE booking.Night WHERE ReservationId=@rid;
    END;
   END
   ELSE IF @op='hostrefund' AND @rs='RefundPending'
   BEGIN
    IF @reported='Settled'
    BEGIN
     UPDATE booking.Reservation SET Status='Refunded' WHERE Id=@rid;
     INSERT booking.HostLedger(ReservationId,Kind,Amount) VALUES(@rid,'refundAdjustment',-@amount);
     DELETE booking.Night WHERE ReservationId=@rid;
    END
    ELSE IF @reported IN('Rejected','Returned')
     UPDATE booking.Reservation SET Status='RefundReview' WHERE Id=@rid;
   END
   ELSE IF @op='hostpayout' AND @rs='Confirmed' AND @reported='Settled'
   BEGIN
    INSERT booking.HostLedger(ReservationId,Kind,Amount) VALUES(@rid,'payout',-@amount);
   END
   ELSE IF @op='pay' AND @reported='Settled'
   BEGIN
    IF @rs='PendingPayment'
    BEGIN
     UPDATE booking.Reservation SET Status='Confirmed' WHERE Id=@rid;
     INSERT booking.HostLedger(ReservationId,Kind,Amount) VALUES(@rid,'earned',@amount);
     INSERT booking.Event(Kind,ReservationId,Payload) VALUES('confirmation',@rid,N'{}');
    END
    ELSE IF @rs IN('CancelPending','Expired')
    BEGIN
     UPDATE booking.Reservation SET Status='RefundPending' WHERE Id=@rid;
     INSERT booking.PaymentJob(Id,ReservationId,Operation,FromAccount,ToAccount,Amount,Mode,BankTransferId)
       VALUES(NEWID(),@rid,'refund',@merchant,@payer,@amount,'normal',@bank);
    END
   END
   ELSE IF @op='pay' AND @reported IN('Rejected','Returned') AND @rs IN('PendingPayment','CancelPending','Expired')
   BEGIN
    UPDATE booking.Reservation SET Status=CASE WHEN @rs='CancelPending' THEN 'Cancelled' WHEN ExpiresAt<=@now THEN 'Expired' ELSE 'Declined' END WHERE Id=@rid;
    DELETE booking.Night WHERE ReservationId=@rid;
   END
   ELSE IF @op IN('refund','compensate') AND @reported='Returned'
   BEGIN
    UPDATE booking.Reservation SET Status='Refunded' WHERE Id=@rid;
    DELETE booking.Night WHERE ReservationId=@rid;
   END
   ELSE IF @op='payout' AND @reported='Settled'
    INSERT booking.HostLedger(ReservationId,Kind,Amount)
    VALUES(@rid,'payout',-@amount);
  END
 END
 ELSE IF @action='tick'
 BEGIN
  DECLARE @expired TABLE(Id uniqueidentifier PRIMARY KEY);
  -- Only jobs proven never claimed can be canceled here. An in-flight job must be reconciled.
  UPDATE TOP(50) p SET State='Rejected'
    OUTPUT inserted.ReservationId INTO @expired
    FROM booking.PaymentJob p
    JOIN booking.Reservation r ON r.Id=p.ReservationId
    WHERE p.Operation IN('pay','checkout') AND p.State='Queued' AND p.Attempts=0 AND r.Status='PendingPayment' AND r.ExpiresAt<=@now;
  UPDATE r SET Status='Expired' FROM booking.Reservation r JOIN @expired e ON e.Id=r.Id;
  DELETE n FROM booking.Night n JOIN @expired e ON e.Id=n.ReservationId;
  -- The persisted UTC checkout timestamp + 5 minutes controls the release. A row lock chooses between
  -- a refund and automatic payout; the separate bank also enforces exclusivity.
  DECLARE @due TABLE(ReservationId uniqueidentifier PRIMARY KEY,IntentId uniqueidentifier,HostAccount bigint,Amount int);
  INSERT @due
   SELECT TOP(20) r.Id,p.BankTransferId,COALESCE(r.HostedPayee,m.HostedHostAccount),r.Amount
   FROM booking.Reservation r WITH(UPDLOCK,READPAST,ROWLOCK)
   JOIN booking.PaymentJob p ON p.ReservationId=r.Id AND p.Operation='checkout' AND p.State='Settled'
   JOIN booking.Room m ON m.Id=r.RoomId
   WHERE r.PaymentMode='hosted' AND r.Status='Confirmed' AND r.Currency='EUR'
     AND r.PayoutEligibleAt<=@now AND p.BankTransferId IS NOT NULL
     AND COALESCE(r.HostedPayee,m.HostedHostAccount)>0
     AND NOT EXISTS(SELECT 1 FROM booking.PaymentJob j WHERE j.ReservationId=r.Id AND j.Operation IN('hostrefund','hostpayout'))
   ORDER BY r.PayoutEligibleAt,r.Id;
  INSERT booking.PaymentJob(Id,ReservationId,Operation,FromAccount,ToAccount,Amount,Mode,BankTransferId)
   SELECT NEWID(),d.ReservationId,'hostpayout',0,d.HostAccount,d.Amount,'normal',d.IntentId
   FROM @due d JOIN booking.Reservation r ON r.Id=d.ReservationId AND r.Status='Confirmed'
   WHERE NOT EXISTS(SELECT 1 FROM booking.PaymentJob j WHERE j.ReservationId=d.ReservationId
     AND j.Operation IN('hostrefund','hostpayout'));
  DECLARE @e uniqueidentifier,@kind varchar(24),@data nvarchar(max);
  SELECT TOP(1) @e=Id,@rid=ReservationId,@kind=Kind,@data=Payload FROM booking.Event WITH(UPDLOCK,READPAST,ROWLOCK)
   WHERE State='Queued' ORDER BY CreatedAt,Id;
  IF @e IS NOT NULL
  BEGIN
   IF NOT EXISTS(SELECT 1 FROM booking.ProcessedEvent WHERE Id=@e)
   BEGIN
    IF @kind='confirmation' AND NOT EXISTS(SELECT 1 FROM booking.Mailbox WHERE DeliveryKey=@e)
     INSERT booking.Mailbox(DeliveryKey,ReservationId) VALUES(@e,@rid);
    ELSE IF @kind='price'
    BEGIN
     DECLARE @room int=JSON_VALUE(@data,'$.roomId'),@day date=JSON_VALUE(@data,'$.night'),
      @price int=JSON_VALUE(@data,'$.price'),@version bigint=JSON_VALUE(@data,'$.version');
     EXEC booking.ProjectPrice @room,@day,@price,@version;
    END
    ELSE IF @kind='review'
    BEGIN
     DECLARE @r int=(SELECT RoomId FROM booking.Reservation WHERE Id=@rid),@stars int=JSON_VALUE(@data,'$.stars');
     UPDATE booking.Rating WITH(UPDLOCK,HOLDLOCK) SET RatingSum=RatingSum+@stars,ReviewCount=ReviewCount+1 WHERE RoomId=@r;
     IF @@ROWCOUNT=0 INSERT booking.Rating VALUES(@r,@stars,1);
    END;
    INSERT booking.ProcessedEvent(Id) VALUES(@e);
   END;
   UPDATE booking.Event SET State='Delivered',Attempts=Attempts+1 WHERE Id=@e;
  END
 END
 ELSE BEGIN SET @code=400; SET @body=N'{"error":"Unknown worker operation."}'; END;
 COMMIT;
 END TRY
 BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
 END CATCH;
 SELECT @code AS StatusCode,ISNULL(@body,N'[]') AS Body;
END;
GO
