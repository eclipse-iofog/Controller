-- The path of a GPS device can be longer than 36 characters
ALTER TABLE "Fogs" ALTER COLUMN gps_device TYPE TEXT;
