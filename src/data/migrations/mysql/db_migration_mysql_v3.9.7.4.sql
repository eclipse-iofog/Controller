ALTER TABLE Fogs MODIFY COLUMN latitude DOUBLE;
ALTER TABLE Fogs MODIFY COLUMN longitude DOUBLE;
-- FLOAT held about 7 digits. Rounding brings the five decimals of an agent back, to within 0.00001.
UPDATE Fogs SET latitude = ROUND(latitude, 5), longitude = ROUND(longitude, 5);
ALTER TABLE Fogs MODIFY COLUMN gps_device TEXT;
