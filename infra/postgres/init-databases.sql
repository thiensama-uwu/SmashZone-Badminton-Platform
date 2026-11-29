-- Create isolated database and dedicated least-privilege role per microservice
CREATE USER auth_svc WITH PASSWORD 'auth_pass';
CREATE DATABASE auth_db OWNER auth_svc;

CREATE USER user_svc WITH PASSWORD 'user_pass';
CREATE DATABASE user_db OWNER user_svc;

CREATE USER court_svc WITH PASSWORD 'court_pass';
CREATE DATABASE court_db OWNER court_svc;

CREATE USER booking_svc WITH PASSWORD 'booking_pass';
CREATE DATABASE booking_db OWNER booking_svc;

CREATE USER payment_svc WITH PASSWORD 'payment_pass';
CREATE DATABASE payment_db OWNER payment_svc;

CREATE USER notification_svc WITH PASSWORD 'notification_pass';
CREATE DATABASE notification_db OWNER notification_svc;

CREATE USER reminder_svc WITH PASSWORD 'reminder_pass';
CREATE DATABASE reminder_db OWNER reminder_svc;
