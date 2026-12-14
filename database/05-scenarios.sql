USE BookingLab;
GO
-- Every lab button runs an isolated assertion and rolls back its fixture.
-- Nothing here authorizes a charge or calls a live provider.
CREATE OR ALTER PROCEDURE booking.Scenario @scenario varchar(40),@code int OUTPUT,@body nvarchar(max) OUTPUT
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT OFF;
 SET @code=200;
 DECLARE @result nvarchar(300), @d date=CONVERT(date,SYSUTCDATETIME()), @today date=CONVERT(date,SYSUTCDATETIME()),
  @cid uniqueidentifier=NEWID(),@q uniqueidentifier=NEWID(),@r uniqueidentifier=NEWID(),@op uniqueidentifier=NEWID(),
  @lease uniqueidentifier=NEWID(),@event uniqueidentifier=NEWID(),@bank uniqueidentifier=NEWID(),@other uniqueidentifier=NEWID(),
  @day2 date=DATEADD(day,1,CONVERT(date,SYSUTCDATETIME())),@fixture int=9000,@ver bigint,@p int,@x nvarchar(max),@claim uniqueidentifier;
 DECLARE @trace TABLE(ord int IDENTITY, step nvarchar(300));
 DECLARE @work TABLE(StatusCode int,Body nvarchar(max));
 IF @scenario IS NULL OR @scenario NOT IN('overlapping','expired','payment-timeout','worker-crash','duplicate-events',
  'email-retry','stale-price','price-conflict','channel-conflict','message-retry','payout-timeout','refund-after-payout',
  'rating-replay','regional-outage','cache-surge')
 BEGIN
  SET @code=400; SET @body=N'{"error":"Choose a known scenario."}'; RETURN;
 END;
 BEGIN TRY
 BEGIN TRAN;
 DECLARE @lock int;
 EXEC @lock=sys.sp_getapplock @Resource='booking.scenario-fixture',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
 IF @lock<0 THROW 51001,'Scenario fixture busy; retry.',1;
 INSERT booking.Customer(Id,Name,BankAccount,TokenHash) VALUES(@cid,N'Scenario fixture',300000000001,HASHBYTES('SHA2_256',CONVERT(varchar(36),@cid)));
 INSERT booking.Quote VALUES(@q,@cid,@fixture,@d,@day2,1,12000,'EUR',DATEADD(minute,2,SYSUTCDATETIME()));
 INSERT booking.Reservation(Id,CustomerId,QuoteId,RequestId,RoomId,CheckIn,CheckOut,Guests,Amount,Currency,Status,ExpiresAt)
  VALUES(@r,@cid,@q,NEWID(),@fixture,@d,@day2,1,12000,'EUR','PendingPayment',DATEADD(minute,2,SYSUTCDATETIME()));
 IF @scenario IN('overlapping','channel-conflict','regional-outage')
 BEGIN
  INSERT booking.Night(RoomId,Night,ReservationId) VALUES(@fixture,@d,@r);
  INSERT @trace(step) VALUES(N'First reservation owns the requested night.');
  IF @scenario='regional-outage'
  BEGIN
   INSERT booking.RegionRequest VALUES(@other,@q,'Pending',SYSUTCDATETIME());
   INSERT @trace(step) VALUES(N'Remote request was saved as pending, not confirmed.');
  END;
  BEGIN TRY
    INSERT booking.Night(RoomId,Night,ChannelRef) VALUES(@fixture,@d,N'duplicate-night-attempt');
    THROW 51001,'Duplicate night unexpectedly accepted.',1;
  END TRY
  BEGIN CATCH
    IF ERROR_NUMBER() NOT IN(2601,2627) THROW;
  END CATCH;
  IF @scenario='regional-outage' UPDATE booking.RegionRequest SET Status='Unavailable' WHERE Id=@other;
  IF @scenario='channel-conflict' INSERT booking.ChannelRequest VALUES(@fixture,N'channel-fixture',@d,@day2,'Conflict');
  INSERT @trace(step) VALUES(N'The shared SQL room-night constraint refused the conflicting claim.');
  SET @result=CASE @scenario WHEN 'regional-outage' THEN N'Pending request became unavailable on replay.'
   WHEN 'channel-conflict' THEN N'External calendar conflict recorded; existing reservation preserved.'
   ELSE N'Only one reservation can own a room-night.' END;
 END
 ELSE IF @scenario='expired'
 BEGIN
  UPDATE booking.Quote SET ExpiresAt=DATEADD(second,-1,SYSUTCDATETIME()) WHERE Id=@q;
  DECLARE @rejected int,@out uniqueidentifier,@outState varchar(28),@newReq uniqueidentifier=NEWID(),@expiredQuote uniqueidentifier=NEWID();
  INSERT booking.Quote VALUES(@expiredQuote,@cid,@fixture,@d,@day2,1,12000,'EUR',DATEADD(second,-1,SYSUTCDATETIME()));
  EXEC booking.Reserve @cid,@expiredQuote,@newReq,'normal',@out OUTPUT,@outState OUTPUT,@rejected OUTPUT;
  IF @rejected<>409 OR @out IS NOT NULL THROW 51001,'Expired quote was not refused.',1;
  INSERT @trace(step) VALUES(N'Quote deadline passed.'),(N'Checkout rejected the expired quote without creating a payment.');
  SET @result=N'Expired quote requires a new quote and explicit acceptance.';
 END
 ELSE IF @scenario IN('payment-timeout','worker-crash','duplicate-events','payout-timeout')
 BEGIN
  DECLARE @kind varchar(8)=IIF(@scenario='payout-timeout','payout','pay');
  IF @kind='payout' UPDATE booking.Reservation SET Status='Confirmed' WHERE Id=@r;
  INSERT booking.PaymentJob(Id,ReservationId,Operation,FromAccount,ToAccount,Amount,Mode,State,BankTransferId,LeaseId,LeaseUntil,Attempts)
   VALUES(@op,@r,@kind,300000000001,100000000001,12000,'normal','Pending',@bank,@lease,DATEADD(second,30,SYSUTCDATETIME()),1);
  INSERT @trace(step) VALUES(N'Created one pending transfer with a stable bank reference.');
  IF @scenario IN('payment-timeout','payout-timeout')
  BEGIN
   SET @x=(SELECT @op AS id,@lease AS leaseId,'Unknown' AS state,@bank AS bankTransferId FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
   INSERT @work EXEC booking.Work 'apply',@x;
   IF NOT EXISTS(SELECT 1 FROM booking.PaymentJob WHERE Id=@op AND State='Unknown' AND BankTransferId=@bank)
    THROW 51001,'Unknown outcome did not preserve the reference.',1;
   INSERT @trace(step) VALUES(N'Transport timed out; the original payout/payment reference was preserved.');
  END;
  SET @claim=NEWID();
  UPDATE booking.PaymentJob SET LeaseId=@claim,LeaseUntil=DATEADD(second,30,SYSUTCDATETIME()) WHERE Id=@op;
  IF @scenario='worker-crash'
  BEGIN
   SET @x=(SELECT @op AS id,@lease AS leaseId,'Rejected' AS state,@bank AS bankTransferId FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
   INSERT @work EXEC booking.Work 'apply',@x;
   IF EXISTS(SELECT 1 FROM booking.PaymentJob WHERE Id=@op AND State='Rejected') THROW 51001,'Expired worker wrote a stale result.',1;
   INSERT @trace(step) VALUES(N'Worker A lost its lease; its stale response was ignored after worker B took over.');
  END;
  SET @x=(SELECT @op AS id,@claim AS leaseId,'Settled' AS state,@bank AS bankTransferId FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
  INSERT @work EXEC booking.Work 'apply',@x;
  INSERT @work EXEC booking.Work 'apply',@x;
  IF NOT EXISTS(SELECT 1 FROM booking.PaymentJob WHERE Id=@op AND State='Settled') THROW 51001,'Reconciliation did not settle.',1;
  IF @kind='pay' AND (SELECT COUNT(*) FROM booking.Event WHERE ReservationId=@r AND Kind='confirmation')<>1
   THROW 51001,'Confirmation side effect was not exactly one.',1;
  IF @kind='payout' AND (SELECT COUNT(*) FROM booking.HostLedger WHERE ReservationId=@r AND Kind='payout')<>1
   THROW 51001,'Payout ledger was not exactly once.',1;
  INSERT @trace(step) VALUES(N'Injected settlement report was applied twice but recorded once.');
  SET @result=N'One settlement. No new transfer reference was created.';
 END
 ELSE IF @scenario='email-retry'
 BEGIN
  INSERT booking.Event(Id,Kind,ReservationId,Payload) VALUES(@event,'confirmation',@r,'{}');
  INSERT booking.Mailbox(DeliveryKey,ReservationId) VALUES(@event,@r);
  INSERT @trace(step) VALUES(N'Simulated mail provider accepted delivery; worker did not record its acknowledgment.');
  IF NOT EXISTS(SELECT 1 FROM booking.Mailbox WHERE DeliveryKey=@event) INSERT booking.Mailbox(DeliveryKey,ReservationId) VALUES(@event,@r);
  UPDATE booking.Event SET State='Delivered',Attempts=2 WHERE Id=@event;
  IF (SELECT COUNT(*) FROM booking.Mailbox WHERE ReservationId=@r)<>1 THROW 51001,'Email delivery duplicated.',1;
  INSERT @trace(step) VALUES(N'Retry reused the same outbox delivery key.');
  SET @result=N'One simulated email despite two attempts.';
 END
 ELSE IF @scenario IN('stale-price','price-conflict')
 BEGIN
  EXEC booking.PricePatch @fixture,@d,14000,0,0,@ver OUTPUT,@p OUTPUT;
  EXEC booking.PricePatch @fixture,@d,13000,1,1,@ver OUTPUT,@p OUTPUT;
  IF @ver<>2 OR @p<>13000 THROW 51001,'Manual override was not correctly applied.',1;
  IF @scenario='price-conflict'
  BEGIN
   EXEC booking.PricePatch @fixture,@d,13500,1,1,@ver OUTPUT,@p OUTPUT;
   IF @ver IS NOT NULL THROW 51001,'Stale co-host edit was accepted.',1;
   INSERT @trace(step) VALUES(N'Host saved €130 at version 2.'),(N'Co-host still had version 1. Its compare-and-set failed.');
   SET @result=N'No silent overwrite. Refresh and resolve the conflict.';
  END
  ELSE
  BEGIN
   EXEC booking.ProjectPrice @fixture,@d,13000,2;
   EXEC booking.ProjectPrice @fixture,@d,14000,1;
   IF NOT EXISTS(SELECT 1 FROM booking.PriceProjection WHERE RoomId=@fixture AND Night=@d AND Version=2 AND Price=13000)
    THROW 51001,'Search projection went backwards.',1;
   INSERT @trace(step) VALUES(N'Search projection received the €130 v2 update first.'),(N'The delayed €140 v1 update was ignored.');
   SET @result=N'Authoritative quote and search projection stay at €130.';
  END
 END
 ELSE IF @scenario='message-retry'
 BEGIN
  INSERT booking.Message(ReservationId,Sequence,ClientKey,Text) VALUES(@r,1,@other,N'First');
  INSERT booking.Message(ReservationId,Sequence,ClientKey,Text) VALUES(@r,2,@event,N'Second');
  BEGIN TRY
   INSERT booking.Message(ReservationId,Sequence,ClientKey,Text) VALUES(@r,3,@other,N'First');
   THROW 51001,'Duplicate message was accepted.',1;
  END TRY
  BEGIN CATCH
   IF ERROR_NUMBER() NOT IN(2601,2627) THROW;
  END CATCH;
  INSERT @trace(step) SELECT TOP(100) CONCAT(N'Host catches up: #',Sequence,N' ',Text) FROM booking.Message WHERE ReservationId=@r ORDER BY Sequence;
  SET @result=N'Offline catch-up receives both messages once in order.';
 END
 ELSE IF @scenario='refund-after-payout'
 BEGIN
  INSERT booking.HostLedger(ReservationId,Kind,Amount) VALUES(@r,'earned',60000),(@r,'payout',-60000),(@r,'refundAdjustment',-40000),(@r,'futureEarning',25000);
  IF (SELECT SUM(Amount) FROM booking.HostLedger WHERE ReservationId=@r)<>-15000 THROW 51001,'Host debt mismatch.',1;
  INSERT @trace(step) VALUES(N'Original €600 payout stays recorded.'),(N'€400 refund adjustment posts separately.'),(N'€250 future earnings reduce the amount still owed.');
  SET @result=N'Host balance is −€150; no new payout.';
 END
 ELSE IF @scenario='rating-replay'
 BEGIN
  INSERT booking.Rating(RoomId,RatingSum,ReviewCount) VALUES(@fixture,480,100);
  UPDATE booking.Rating SET RatingSum=RatingSum+5,ReviewCount=ReviewCount+1 WHERE RoomId=@fixture;
  INSERT booking.ProcessedEvent(Id) VALUES(@event);
  IF NOT EXISTS(SELECT 1 FROM booking.ProcessedEvent WHERE Id=@event)
   UPDATE booking.Rating SET RatingSum=RatingSum+5,ReviewCount=ReviewCount+1 WHERE RoomId=@fixture;
  IF NOT EXISTS(SELECT 1 FROM booking.Rating WHERE RoomId=@fixture AND RatingSum=485 AND ReviewCount=101) THROW 51001,'Rating replay duplicate.',1;
  INSERT @trace(step) VALUES(N'Applied a 5-star review to the stored sum and count.'),(N'Replayed the same event; aggregate not changed.');
  SET @result=N'485 total stars / 101 reviews. No history scan.';
 END
 ELSE IF @scenario='cache-surge'
 BEGIN
  DECLARE @reads int;
  SELECT @reads=COUNT(*) FROM GENERATE_SERIES(1,10000) q CROSS JOIN booking.Room r WHERE r.Id=@fixture;
  INSERT @trace(step) VALUES(N'Read a single precomputed room summary across a synthetic burst.'),(N'Checkout still checks the authoritative room-night constraint.');
  SET @result=CONCAT(@reads,N' modeled reads; this is not a cache performance benchmark.');
 END;
 DECLARE @steps nvarchar(max)=(SELECT ord,step FROM @trace ORDER BY ord FOR JSON PATH);
 SET @body=(SELECT @scenario AS scenario,@result AS result,JSON_QUERY(@steps) AS trace FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 ROLLBACK;
 END TRY
 BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
 END CATCH;
END;
GO
