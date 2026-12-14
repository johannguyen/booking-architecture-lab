USE BookingLab;
GO
CREATE OR ALTER PROCEDURE booking.Reserve
 @customer uniqueidentifier,@quote uniqueidentifier,@request uniqueidentifier,@mode varchar(8)='normal',
 @id uniqueidentifier OUTPUT,@status varchar(28) OUTPUT,@code int OUTPUT,@paymentMode varchar(8)='bundled'
AS
BEGIN
 SET NOCOUNT ON;
 DECLARE @quoted uniqueidentifier,@room int,@start date,@end date,@amount int,@currency char(3),@guests int,@expires datetime2,
  @account bigint,@hostedPayee bigint,@lock int,@resource nvarchar(255)=CONCAT('booking.request:',CONVERT(varchar(36),@customer),':',CONVERT(varchar(36),@request));
 SET @id=NULL; SET @status=NULL;
 IF @request IS NULL OR @quote IS NULL OR @customer IS NULL OR @paymentMode NOT IN('bundled','hosted') BEGIN SET @code=400; RETURN; END;
 BEGIN TRY
  BEGIN TRAN;
  EXEC @lock=sys.sp_getapplock @Resource=@resource,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=5000;
  IF @lock<0 THROW 51000,'Could not claim booking request',1;
  SELECT @id=Id,@quoted=QuoteId,@status=Status FROM booking.Reservation WHERE CustomerId=@customer AND RequestId=@request;
  IF @id IS NOT NULL BEGIN SET @code=IIF(@quoted=@quote,200,409); COMMIT; RETURN; END;
  SELECT @room=RoomId,@start=CheckIn,@end=CheckOut,@amount=Amount,@currency=Currency,@guests=Guests,@expires=ExpiresAt
  FROM booking.Quote WITH(UPDLOCK) WHERE Id=@quote AND CustomerId=@customer;
  IF @room IS NULL OR @expires<=SYSUTCDATETIME() OR EXISTS(SELECT 1 FROM booking.Reservation WHERE QuoteId=@quote)
  BEGIN SET @code=409; COMMIT; RETURN; END;
  SELECT @account=BankAccount FROM booking.Customer WHERE Id=@customer;
  SET @id=NEWID(); SET @status='PendingPayment';
  IF @paymentMode='bundled' AND @account IS NULL BEGIN SET @code=409; COMMIT; RETURN; END;
  IF @paymentMode='hosted' SELECT @hostedPayee=HostedHostAccount FROM booking.Room WHERE Id=@room;
  INSERT booking.Reservation(Id,CustomerId,QuoteId,RequestId,RoomId,CheckIn,CheckOut,Guests,Amount,Currency,Status,ExpiresAt,PaymentMode,HostedPayee,CheckoutAt)
  VALUES(@id,@customer,@quote,@request,@room,@start,@end,@guests,@amount,@currency,@status,DATEADD(minute,2,SYSUTCDATETIME()),@paymentMode,@hostedPayee,DATEADD(hour,11,CONVERT(datetime2(0),@end)));
  INSERT booking.Night(RoomId,Night,ReservationId) SELECT @room,Night,@id FROM booking.Nights(@start,@end);
  INSERT booking.PaymentJob(Id,ReservationId,Operation,FromAccount,ToAccount,Amount,Mode)
  VALUES(NEWID(),@id,IIF(@paymentMode='hosted','checkout','pay'),
    IIF(@paymentMode='hosted',0,@account),IIF(@paymentMode='hosted',0,100000000001),@amount,@mode);
  COMMIT; SET @code=202;
 END TRY
 BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK;
  IF ERROR_NUMBER() IN(2601,2627,1205) BEGIN SET @id=NULL; SET @status=NULL; SET @code=409; RETURN; END;
  THROW;
 END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE booking.PricePatch
 @room int,@date date,@price int,@version bigint,@manual bit,@newVersion bigint OUTPUT,@effective int OUTPUT
AS
BEGIN
 SET NOCOUNT ON;
 DECLARE @base int=(SELECT Price FROM booking.Room WHERE Id=@room),@v bigint,@auto int,@override int;
 SET @newVersion=NULL; SET @effective=NULL;
 IF @base IS NULL OR @date IS NULL OR (@price IS NULL AND @manual=0) OR @price NOT BETWEEN 1 AND 1000000 RETURN;
 BEGIN TRY
 BEGIN TRAN;
 SELECT @v=Version,@auto=AutomaticPrice,@override=ManualPrice FROM booking.NightPrice WITH(UPDLOCK,HOLDLOCK) WHERE RoomId=@room AND Night=@date;
 IF ISNULL(@v,0)<>@version BEGIN COMMIT; RETURN; END;
 SET @newVersion=ISNULL(@v,0)+1;
 IF @manual=1 SET @override=@price;
 ELSE SET @auto=@price;
 SET @auto=ISNULL(@auto,@base);
 SET @effective=COALESCE(@override,@auto);
 IF @v IS NULL INSERT booking.NightPrice VALUES(@room,@date,@auto,@override,@newVersion);
 ELSE UPDATE booking.NightPrice SET AutomaticPrice=@auto,ManualPrice=@override,Version=@newVersion WHERE RoomId=@room AND Night=@date;
 INSERT booking.Event(Kind,Payload) SELECT 'price',(SELECT @room AS roomId,@date AS night,@effective AS price,@newVersion AS version FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
 COMMIT;
 END TRY
 BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
 END CATCH;
END;
GO
