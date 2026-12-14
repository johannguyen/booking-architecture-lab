USE master;
GO
IF SUSER_ID('booking_api') IS NULL CREATE LOGIN booking_api WITH PASSWORD='$(BOOKING_API_PASSWORD)', CHECK_POLICY=OFF;
IF SUSER_ID('booking_worker') IS NULL CREATE LOGIN booking_worker WITH PASSWORD='$(BOOKING_WORKER_PASSWORD)', CHECK_POLICY=OFF;
GO
USE BookingLab;
GO
IF DATABASE_PRINCIPAL_ID('booking_api') IS NULL CREATE USER booking_api FOR LOGIN booking_api;
IF DATABASE_PRINCIPAL_ID('booking_worker') IS NULL CREATE USER booking_worker FOR LOGIN booking_worker;
GRANT EXECUTE ON booking.Api TO booking_api,booking_worker;
GRANT EXECUTE ON booking.Work TO booking_worker;
GO

GRANT EXECUTE ON booking.ListingIndexWatermark TO booking_worker;
GRANT EXECUTE ON booking.ListingIndexPage TO booking_worker;

GRANT EXECUTE ON booking.ListingIndexPrepareWindow TO booking_worker;
