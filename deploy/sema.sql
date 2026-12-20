-- Otomatik üretildi: deploy/sema-uret.sh. Elle düzenlemeyin.
-- Kapsadığı son migration: 20261220140000_ekran_gorunumu
\set ON_ERROR_STOP on
--
-- PostgreSQL database dump
--


-- Dumped from database version 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)
-- Dumped by pg_dump version 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: btree_gist; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;


--
-- Name: EXTENSION btree_gist; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION btree_gist IS 'support for indexing common datatypes in GiST';


--
-- Name: AppointmentSource; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."AppointmentSource" AS ENUM (
    'ONLINE',
    'WALK_IN',
    'MANUAL'
);


--
-- Name: AppointmentStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."AppointmentStatus" AS ENUM (
    'BOOKED',
    'CHECKED_IN',
    'IN_PROGRESS',
    'COMPLETED',
    'NO_SHOW',
    'CANCELED'
);


--
-- Name: BlockKind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."BlockKind" AS ENUM (
    'HOLIDAY',
    'SICK_LEAVE',
    'EMERGENCY',
    'BREAK',
    'OTHER'
);


--
-- Name: CancelReason; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."CancelReason" AS ENUM (
    'CUSTOMER',
    'SHOP_CLOSED',
    'SHOP_MANUAL'
);


--
-- Name: DeviceScope; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."DeviceScope" AS ENUM (
    'BOARD_COUNTER',
    'BOARD_TV'
);


--
-- Name: JobStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."JobStatus" AS ENUM (
    'PENDING',
    'SENDING',
    'SENT',
    'FAILED',
    'SKIPPED'
);


--
-- Name: NotificationChannel; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NotificationChannel" AS ENUM (
    'SMS',
    'WHATSAPP',
    'WEB_PUSH'
);


--
-- Name: NotificationKind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."NotificationKind" AS ENUM (
    'CONFIRMATION',
    'REMINDER_24H',
    'REMINDER_1H',
    'CANCELED_BY_SHOP'
);


--
-- Name: PaymentStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."PaymentStatus" AS ENUM (
    'PENDING',
    'PAID',
    'FAILED',
    'REFUNDED'
);


--
-- Name: SubscriptionStatus; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."SubscriptionStatus" AS ENUM (
    'TRIAL',
    'ACTIVE',
    'PAST_DUE',
    'PASSIVE'
);


--
-- Name: UserRole; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public."UserRole" AS ENUM (
    'SUPER_ADMIN',
    'OWNER',
    'STAFF'
);


--
-- Name: app_current_shop(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.app_current_shop() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$ SELECT NULLIF(current_setting('app.shop_id', true), '')::uuid $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: Appointment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Appointment" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    "staffId" uuid NOT NULL,
    "serviceId" uuid NOT NULL,
    "customerId" uuid NOT NULL,
    "startsAt" timestamp(3) with time zone NOT NULL,
    "endsAt" timestamp(3) with time zone NOT NULL,
    status public."AppointmentStatus" DEFAULT 'BOOKED'::public."AppointmentStatus" NOT NULL,
    "prevStatus" public."AppointmentStatus",
    "statusChangedAt" timestamp(3) with time zone,
    source public."AppointmentSource" DEFAULT 'ONLINE'::public."AppointmentSource" NOT NULL,
    "serviceName" text NOT NULL,
    "durationMin" integer NOT NULL,
    "priceMinor" integer NOT NULL,
    note text,
    "cancelReason" public."CancelReason",
    "checkedInAt" timestamp(3) with time zone,
    "startedAt" timestamp(3) with time zone,
    "completedAt" timestamp(3) with time zone,
    "canceledAt" timestamp(3) with time zone,
    revision integer DEFAULT 0 NOT NULL,
    "manageToken" text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT appointment_time_order CHECK (("endsAt" > "startsAt"))
);


--
-- Name: AuditLog; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."AuditLog" (
    id uuid NOT NULL,
    "shopId" uuid,
    "actorId" uuid,
    action text NOT NULL,
    entity text NOT NULL,
    "entityId" text,
    data jsonb,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: Customer; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Customer" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    name text NOT NULL,
    phone text,
    "phoneVerifiedAt" timestamp(3) with time zone,
    "marketingOptIn" boolean DEFAULT false NOT NULL,
    notes text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "notifyChannel" public."NotificationChannel"
);


--
-- Name: Device; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Device" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    name text NOT NULL,
    scope public."DeviceScope" DEFAULT 'BOARD_COUNTER'::public."DeviceScope" NOT NULL,
    "tokenHash" text NOT NULL,
    "lastSeenAt" timestamp(3) with time zone,
    "revokedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    screen text
);


--
-- Name: DevicePairing; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."DevicePairing" (
    id uuid NOT NULL,
    "codeHash" text NOT NULL,
    "tokenHash" text NOT NULL,
    "expiresAt" timestamp(3) with time zone NOT NULL,
    "shopId" uuid,
    "deviceId" uuid,
    "claimedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: NotificationJob; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."NotificationJob" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    "appointmentId" uuid NOT NULL,
    "customerId" uuid NOT NULL,
    kind public."NotificationKind" NOT NULL,
    channel public."NotificationChannel" NOT NULL,
    "runAt" timestamp(3) with time zone NOT NULL,
    status public."JobStatus" DEFAULT 'PENDING'::public."JobStatus" NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    "lastError" text,
    "sentAt" timestamp(3) with time zone,
    "dedupeKey" text NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "lockedAt" timestamp(3) with time zone,
    "providerRef" text,
    "smsParts" integer
);


--
-- Name: OtpCode; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."OtpCode" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    phone text NOT NULL,
    "codeHash" text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    "expiresAt" timestamp(3) with time zone NOT NULL,
    "consumedAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    channel public."NotificationChannel" DEFAULT 'SMS'::public."NotificationChannel" NOT NULL
);


--
-- Name: Payment; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Payment" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    "subscriptionId" uuid NOT NULL,
    "amountMinor" integer NOT NULL,
    currency text DEFAULT 'TRY'::text NOT NULL,
    status public."PaymentStatus" DEFAULT 'PENDING'::public."PaymentStatus" NOT NULL,
    provider text NOT NULL,
    "providerRef" text,
    "invoiceNo" text,
    "periodStart" timestamp(3) with time zone,
    "periodEnd" timestamp(3) with time zone,
    "paidAt" timestamp(3) with time zone,
    "failureReason" text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    method text,
    note text,
    "recordedById" uuid
);


--
-- Name: Plan; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Plan" (
    id uuid NOT NULL,
    code text NOT NULL,
    name text NOT NULL,
    "priceMinor" integer NOT NULL,
    currency text DEFAULT 'TRY'::text NOT NULL,
    "intervalMonths" integer DEFAULT 1 NOT NULL,
    "maxStaff" integer DEFAULT 1 NOT NULL,
    "smsQuotaMonthly" integer DEFAULT 0 NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL
);


--
-- Name: PlatformSetting; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."PlatformSetting" (
    id integer DEFAULT 1 NOT NULL,
    "phoneVerification" boolean DEFAULT false NOT NULL,
    "updatedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "boardLayout" jsonb,
    CONSTRAINT "PlatformSetting_tek_satir" CHECK ((id = 1))
);


--
-- Name: PushSubscription; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."PushSubscription" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    "customerId" uuid NOT NULL,
    endpoint text NOT NULL,
    p256dh text NOT NULL,
    auth text NOT NULL,
    "userAgent" text,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "lastSentAt" timestamp(3) with time zone
);


--
-- Name: Service; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Service" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    name text NOT NULL,
    "durationMin" integer NOT NULL,
    "priceMinor" integer NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: Shop; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Shop" (
    id uuid NOT NULL,
    slug text NOT NULL,
    "shortCode" text NOT NULL,
    name text NOT NULL,
    phone text,
    address text,
    "logoUrl" text,
    timezone text DEFAULT 'Europe/Istanbul'::text NOT NULL,
    currency text DEFAULT 'TRY'::text NOT NULL,
    "slotStepMin" integer DEFAULT 15 NOT NULL,
    "bookingLeadMin" integer DEFAULT 30 NOT NULL,
    "bookingHorizonDays" integer DEFAULT 30 NOT NULL,
    "notifyChannels" public."NotificationChannel"[] DEFAULT ARRAY['SMS'::public."NotificationChannel"],
    "scheduleVersion" integer DEFAULT 0 NOT NULL,
    "isPublished" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    "pushOnlyReminder1h" boolean DEFAULT false NOT NULL,
    "smsQuotaOverride" integer,
    latitude double precision,
    longitude double precision,
    "mapsUrl" text,
    CONSTRAINT "Shop_harita_baglantisi" CHECK ((("mapsUrl" IS NULL) OR ((latitude IS NOT NULL) AND (length("mapsUrl") <= 500) AND ("mapsUrl" ~~ 'https://%'::text)))),
    CONSTRAINT "Shop_konum" CHECK ((((latitude IS NULL) = (longitude IS NULL)) AND ((latitude IS NULL) OR (((latitude >= ('-90'::integer)::double precision) AND (latitude <= (90)::double precision)) AND ((longitude >= ('-180'::integer)::double precision) AND (longitude <= (180)::double precision))))))
);


--
-- Name: ShopLogo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ShopLogo" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    mime text NOT NULL,
    bytes bytea NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "ShopLogo_boyut" CHECK (((octet_length(bytes) >= 1) AND (octet_length(bytes) <= 524288))),
    CONSTRAINT "ShopLogo_tur" CHECK ((mime = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'image/webp'::text])))
);


--
-- Name: ShopSlugAlias; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."ShopSlugAlias" (
    slug text NOT NULL,
    "shopId" uuid NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: Staff; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Staff" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    "userId" uuid,
    name text NOT NULL,
    color text,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: StaffService; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."StaffService" (
    "shopId" uuid NOT NULL,
    "staffId" uuid NOT NULL,
    "serviceId" uuid NOT NULL
);


--
-- Name: Subscription; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Subscription" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    "planId" uuid,
    status public."SubscriptionStatus" DEFAULT 'TRIAL'::public."SubscriptionStatus" NOT NULL,
    "trialEndsAt" timestamp(3) with time zone,
    "currentPeriodStart" timestamp(3) with time zone,
    "currentPeriodEnd" timestamp(3) with time zone,
    "graceEndsAt" timestamp(3) with time zone,
    "canceledAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL
);


--
-- Name: TimeBlock; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."TimeBlock" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    "staffId" uuid,
    "startsAt" timestamp(3) with time zone NOT NULL,
    "endsAt" timestamp(3) with time zone NOT NULL,
    "allDay" boolean DEFAULT false NOT NULL,
    kind public."BlockKind" DEFAULT 'OTHER'::public."BlockKind" NOT NULL,
    reason text,
    "createdById" uuid,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT time_block_time_order CHECK (("endsAt" > "startsAt"))
);


--
-- Name: User; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."User" (
    id uuid NOT NULL,
    "shopId" uuid,
    email text NOT NULL,
    "passwordHash" text NOT NULL,
    "totpSecret" text,
    name text NOT NULL,
    role public."UserRole" NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "lastLoginAt" timestamp(3) with time zone,
    "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "totpLastStep" integer,
    "passwordTemporary" boolean DEFAULT false NOT NULL
);


--
-- Name: WorkingDay; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."WorkingDay" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    "staffId" uuid,
    weekday integer NOT NULL,
    "isOpen" boolean DEFAULT true NOT NULL,
    "updatedAt" timestamp(3) with time zone NOT NULL,
    CONSTRAINT working_day_weekday CHECK (((weekday >= 1) AND (weekday <= 7)))
);


--
-- Name: WorkingInterval; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."WorkingInterval" (
    id uuid NOT NULL,
    "shopId" uuid NOT NULL,
    "workingDayId" uuid NOT NULL,
    "startMin" integer NOT NULL,
    "endMin" integer NOT NULL,
    CONSTRAINT working_interval_range CHECK ((("startMin" >= 0) AND ("startMin" < 1440) AND ("endMin" <= 1800) AND ("startMin" < "endMin")))
);


--
-- Name: Appointment Appointment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Appointment"
    ADD CONSTRAINT "Appointment_pkey" PRIMARY KEY (id);


--
-- Name: AuditLog AuditLog_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuditLog"
    ADD CONSTRAINT "AuditLog_pkey" PRIMARY KEY (id);


--
-- Name: Customer Customer_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Customer"
    ADD CONSTRAINT "Customer_pkey" PRIMARY KEY (id);


--
-- Name: DevicePairing DevicePairing_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."DevicePairing"
    ADD CONSTRAINT "DevicePairing_pkey" PRIMARY KEY (id);


--
-- Name: Device Device_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Device"
    ADD CONSTRAINT "Device_pkey" PRIMARY KEY (id);


--
-- Name: NotificationJob NotificationJob_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NotificationJob"
    ADD CONSTRAINT "NotificationJob_pkey" PRIMARY KEY (id);


--
-- Name: OtpCode OtpCode_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."OtpCode"
    ADD CONSTRAINT "OtpCode_pkey" PRIMARY KEY (id);


--
-- Name: Payment Payment_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Payment"
    ADD CONSTRAINT "Payment_pkey" PRIMARY KEY (id);


--
-- Name: Plan Plan_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Plan"
    ADD CONSTRAINT "Plan_pkey" PRIMARY KEY (id);


--
-- Name: PlatformSetting PlatformSetting_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PlatformSetting"
    ADD CONSTRAINT "PlatformSetting_pkey" PRIMARY KEY (id);


--
-- Name: PushSubscription PushSubscription_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PushSubscription"
    ADD CONSTRAINT "PushSubscription_pkey" PRIMARY KEY (id);


--
-- Name: Service Service_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Service"
    ADD CONSTRAINT "Service_pkey" PRIMARY KEY (id);


--
-- Name: ShopLogo ShopLogo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ShopLogo"
    ADD CONSTRAINT "ShopLogo_pkey" PRIMARY KEY (id);


--
-- Name: ShopSlugAlias ShopSlugAlias_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ShopSlugAlias"
    ADD CONSTRAINT "ShopSlugAlias_pkey" PRIMARY KEY (slug);


--
-- Name: Shop Shop_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Shop"
    ADD CONSTRAINT "Shop_pkey" PRIMARY KEY (id);


--
-- Name: StaffService StaffService_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StaffService"
    ADD CONSTRAINT "StaffService_pkey" PRIMARY KEY ("staffId", "serviceId");


--
-- Name: Staff Staff_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Staff"
    ADD CONSTRAINT "Staff_pkey" PRIMARY KEY (id);


--
-- Name: Subscription Subscription_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Subscription"
    ADD CONSTRAINT "Subscription_pkey" PRIMARY KEY (id);


--
-- Name: TimeBlock TimeBlock_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TimeBlock"
    ADD CONSTRAINT "TimeBlock_pkey" PRIMARY KEY (id);


--
-- Name: User User_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."User"
    ADD CONSTRAINT "User_pkey" PRIMARY KEY (id);


--
-- Name: WorkingDay WorkingDay_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WorkingDay"
    ADD CONSTRAINT "WorkingDay_pkey" PRIMARY KEY (id);


--
-- Name: WorkingInterval WorkingInterval_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WorkingInterval"
    ADD CONSTRAINT "WorkingInterval_pkey" PRIMARY KEY (id);


--
-- Name: Appointment appointment_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Appointment"
    ADD CONSTRAINT appointment_no_overlap EXCLUDE USING gist ("staffId" WITH =, tstzrange("startsAt", "endsAt", '[)'::text) WITH &&) WHERE ((status <> ALL (ARRAY['CANCELED'::public."AppointmentStatus", 'NO_SHOW'::public."AppointmentStatus"])));


--
-- Name: WorkingInterval working_interval_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WorkingInterval"
    ADD CONSTRAINT working_interval_no_overlap EXCLUDE USING gist ("workingDayId" WITH =, int4range("startMin", "endMin", '[)'::text) WITH &&);


--
-- Name: Appointment_customerId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Appointment_customerId_idx" ON public."Appointment" USING btree ("customerId");


--
-- Name: Appointment_id_shopId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Appointment_id_shopId_key" ON public."Appointment" USING btree (id, "shopId");


--
-- Name: Appointment_manageToken_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Appointment_manageToken_key" ON public."Appointment" USING btree ("manageToken");


--
-- Name: Appointment_shopId_staffId_startsAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Appointment_shopId_staffId_startsAt_idx" ON public."Appointment" USING btree ("shopId", "staffId", "startsAt");


--
-- Name: Appointment_shopId_startsAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Appointment_shopId_startsAt_idx" ON public."Appointment" USING btree ("shopId", "startsAt");


--
-- Name: AuditLog_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuditLog_createdAt_idx" ON public."AuditLog" USING btree ("createdAt");


--
-- Name: AuditLog_shopId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "AuditLog_shopId_createdAt_idx" ON public."AuditLog" USING btree ("shopId", "createdAt");


--
-- Name: Customer_id_shopId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Customer_id_shopId_key" ON public."Customer" USING btree (id, "shopId");


--
-- Name: Customer_shopId_phone_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Customer_shopId_phone_key" ON public."Customer" USING btree ("shopId", phone);


--
-- Name: DevicePairing_codeHash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "DevicePairing_codeHash_key" ON public."DevicePairing" USING btree ("codeHash");


--
-- Name: DevicePairing_deviceId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "DevicePairing_deviceId_key" ON public."DevicePairing" USING btree ("deviceId");


--
-- Name: DevicePairing_expiresAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "DevicePairing_expiresAt_idx" ON public."DevicePairing" USING btree ("expiresAt");


--
-- Name: DevicePairing_tokenHash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "DevicePairing_tokenHash_key" ON public."DevicePairing" USING btree ("tokenHash");


--
-- Name: Device_shopId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Device_shopId_idx" ON public."Device" USING btree ("shopId");


--
-- Name: Device_tokenHash_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Device_tokenHash_key" ON public."Device" USING btree ("tokenHash");


--
-- Name: NotificationJob_dedupeKey_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "NotificationJob_dedupeKey_key" ON public."NotificationJob" USING btree ("dedupeKey");


--
-- Name: NotificationJob_shopId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NotificationJob_shopId_idx" ON public."NotificationJob" USING btree ("shopId");


--
-- Name: NotificationJob_status_runAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "NotificationJob_status_runAt_idx" ON public."NotificationJob" USING btree (status, "runAt");


--
-- Name: OtpCode_shopId_phone_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "OtpCode_shopId_phone_createdAt_idx" ON public."OtpCode" USING btree ("shopId", phone, "createdAt");


--
-- Name: Payment_provider_providerRef_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Payment_provider_providerRef_key" ON public."Payment" USING btree (provider, "providerRef");


--
-- Name: Payment_shopId_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Payment_shopId_createdAt_idx" ON public."Payment" USING btree ("shopId", "createdAt");


--
-- Name: Payment_status_createdAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Payment_status_createdAt_idx" ON public."Payment" USING btree (status, "createdAt");


--
-- Name: Payment_status_paidAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Payment_status_paidAt_idx" ON public."Payment" USING btree (status, "paidAt");


--
-- Name: Plan_code_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Plan_code_key" ON public."Plan" USING btree (code);


--
-- Name: PushSubscription_customerId_endpoint_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "PushSubscription_customerId_endpoint_key" ON public."PushSubscription" USING btree ("customerId", endpoint);


--
-- Name: PushSubscription_endpoint_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PushSubscription_endpoint_idx" ON public."PushSubscription" USING btree (endpoint);


--
-- Name: PushSubscription_shopId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "PushSubscription_shopId_idx" ON public."PushSubscription" USING btree ("shopId");


--
-- Name: Service_id_shopId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Service_id_shopId_key" ON public."Service" USING btree (id, "shopId");


--
-- Name: Service_shopId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Service_shopId_idx" ON public."Service" USING btree ("shopId");


--
-- Name: ShopLogo_shopId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "ShopLogo_shopId_key" ON public."ShopLogo" USING btree ("shopId");


--
-- Name: ShopSlugAlias_shopId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "ShopSlugAlias_shopId_idx" ON public."ShopSlugAlias" USING btree ("shopId");


--
-- Name: Shop_shortCode_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Shop_shortCode_key" ON public."Shop" USING btree ("shortCode");


--
-- Name: Shop_slug_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Shop_slug_key" ON public."Shop" USING btree (slug);


--
-- Name: StaffService_shopId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "StaffService_shopId_idx" ON public."StaffService" USING btree ("shopId");


--
-- Name: Staff_id_shopId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Staff_id_shopId_key" ON public."Staff" USING btree (id, "shopId");


--
-- Name: Staff_shopId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Staff_shopId_idx" ON public."Staff" USING btree ("shopId");


--
-- Name: Staff_userId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Staff_userId_key" ON public."Staff" USING btree ("userId");


--
-- Name: Subscription_shopId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "Subscription_shopId_key" ON public."Subscription" USING btree ("shopId");


--
-- Name: Subscription_status_currentPeriodEnd_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Subscription_status_currentPeriodEnd_idx" ON public."Subscription" USING btree (status, "currentPeriodEnd");


--
-- Name: Subscription_status_trialEndsAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "Subscription_status_trialEndsAt_idx" ON public."Subscription" USING btree (status, "trialEndsAt");


--
-- Name: TimeBlock_shopId_staffId_startsAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TimeBlock_shopId_staffId_startsAt_idx" ON public."TimeBlock" USING btree ("shopId", "staffId", "startsAt");


--
-- Name: TimeBlock_shopId_startsAt_endsAt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "TimeBlock_shopId_startsAt_endsAt_idx" ON public."TimeBlock" USING btree ("shopId", "startsAt", "endsAt");


--
-- Name: User_email_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "User_email_key" ON public."User" USING btree (email);


--
-- Name: User_shopId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "User_shopId_idx" ON public."User" USING btree ("shopId");


--
-- Name: WorkingDay_id_shopId_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "WorkingDay_id_shopId_key" ON public."WorkingDay" USING btree (id, "shopId");


--
-- Name: WorkingDay_shopId_staffId_weekday_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "WorkingDay_shopId_staffId_weekday_key" ON public."WorkingDay" USING btree ("shopId", "staffId", weekday);


--
-- Name: WorkingInterval_shopId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "WorkingInterval_shopId_idx" ON public."WorkingInterval" USING btree ("shopId");


--
-- Name: WorkingInterval_workingDayId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "WorkingInterval_workingDayId_idx" ON public."WorkingInterval" USING btree ("workingDayId");


--
-- Name: appointment_one_in_progress_per_staff; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX appointment_one_in_progress_per_staff ON public."Appointment" USING btree ("staffId") WHERE (status = 'IN_PROGRESS'::public."AppointmentStatus");


--
-- Name: notification_job_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notification_job_due_idx ON public."NotificationJob" USING btree ("runAt") WHERE (status = 'PENDING'::public."JobStatus");


--
-- Name: working_day_shop_weekday_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX working_day_shop_weekday_uq ON public."WorkingDay" USING btree ("shopId", weekday) WHERE ("staffId" IS NULL);


--
-- Name: Appointment Appointment_customerId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Appointment"
    ADD CONSTRAINT "Appointment_customerId_shopId_fkey" FOREIGN KEY ("customerId", "shopId") REFERENCES public."Customer"(id, "shopId") ON UPDATE CASCADE;


--
-- Name: Appointment Appointment_serviceId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Appointment"
    ADD CONSTRAINT "Appointment_serviceId_shopId_fkey" FOREIGN KEY ("serviceId", "shopId") REFERENCES public."Service"(id, "shopId") ON UPDATE CASCADE;


--
-- Name: Appointment Appointment_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Appointment"
    ADD CONSTRAINT "Appointment_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: Appointment Appointment_staffId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Appointment"
    ADD CONSTRAINT "Appointment_staffId_shopId_fkey" FOREIGN KEY ("staffId", "shopId") REFERENCES public."Staff"(id, "shopId") ON UPDATE CASCADE;


--
-- Name: AuditLog AuditLog_actorId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuditLog"
    ADD CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;


--
-- Name: AuditLog AuditLog_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."AuditLog"
    ADD CONSTRAINT "AuditLog_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE SET NULL;


--
-- Name: Customer Customer_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Customer"
    ADD CONSTRAINT "Customer_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: Device Device_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Device"
    ADD CONSTRAINT "Device_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: NotificationJob NotificationJob_appointmentId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NotificationJob"
    ADD CONSTRAINT "NotificationJob_appointmentId_shopId_fkey" FOREIGN KEY ("appointmentId", "shopId") REFERENCES public."Appointment"(id, "shopId") ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: NotificationJob NotificationJob_customerId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NotificationJob"
    ADD CONSTRAINT "NotificationJob_customerId_shopId_fkey" FOREIGN KEY ("customerId", "shopId") REFERENCES public."Customer"(id, "shopId") ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: NotificationJob NotificationJob_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."NotificationJob"
    ADD CONSTRAINT "NotificationJob_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: OtpCode OtpCode_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."OtpCode"
    ADD CONSTRAINT "OtpCode_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: Payment Payment_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Payment"
    ADD CONSTRAINT "Payment_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: Payment Payment_subscriptionId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Payment"
    ADD CONSTRAINT "Payment_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES public."Subscription"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: PushSubscription PushSubscription_customerId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."PushSubscription"
    ADD CONSTRAINT "PushSubscription_customerId_shopId_fkey" FOREIGN KEY ("customerId", "shopId") REFERENCES public."Customer"(id, "shopId") ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: Service Service_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Service"
    ADD CONSTRAINT "Service_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ShopLogo ShopLogo_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ShopLogo"
    ADD CONSTRAINT "ShopLogo_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: ShopSlugAlias ShopSlugAlias_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."ShopSlugAlias"
    ADD CONSTRAINT "ShopSlugAlias_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: StaffService StaffService_serviceId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StaffService"
    ADD CONSTRAINT "StaffService_serviceId_shopId_fkey" FOREIGN KEY ("serviceId", "shopId") REFERENCES public."Service"(id, "shopId") ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: StaffService StaffService_staffId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."StaffService"
    ADD CONSTRAINT "StaffService_staffId_shopId_fkey" FOREIGN KEY ("staffId", "shopId") REFERENCES public."Staff"(id, "shopId") ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: Staff Staff_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Staff"
    ADD CONSTRAINT "Staff_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: Staff Staff_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Staff"
    ADD CONSTRAINT "Staff_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;


--
-- Name: Subscription Subscription_planId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Subscription"
    ADD CONSTRAINT "Subscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES public."Plan"(id) ON UPDATE CASCADE ON DELETE SET NULL;


--
-- Name: Subscription Subscription_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Subscription"
    ADD CONSTRAINT "Subscription_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: TimeBlock TimeBlock_createdById_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TimeBlock"
    ADD CONSTRAINT "TimeBlock_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;


--
-- Name: TimeBlock TimeBlock_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TimeBlock"
    ADD CONSTRAINT "TimeBlock_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: TimeBlock TimeBlock_staffId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."TimeBlock"
    ADD CONSTRAINT "TimeBlock_staffId_shopId_fkey" FOREIGN KEY ("staffId", "shopId") REFERENCES public."Staff"(id, "shopId") ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: User User_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."User"
    ADD CONSTRAINT "User_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: WorkingDay WorkingDay_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WorkingDay"
    ADD CONSTRAINT "WorkingDay_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES public."Shop"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: WorkingDay WorkingDay_staffId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WorkingDay"
    ADD CONSTRAINT "WorkingDay_staffId_shopId_fkey" FOREIGN KEY ("staffId", "shopId") REFERENCES public."Staff"(id, "shopId") ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: WorkingInterval WorkingInterval_workingDayId_shopId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."WorkingInterval"
    ADD CONSTRAINT "WorkingInterval_workingDayId_shopId_fkey" FOREIGN KEY ("workingDayId", "shopId") REFERENCES public."WorkingDay"(id, "shopId") ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: Appointment; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Appointment" ENABLE ROW LEVEL SECURITY;

--
-- Name: AuditLog; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."AuditLog" ENABLE ROW LEVEL SECURITY;

--
-- Name: Customer; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Customer" ENABLE ROW LEVEL SECURITY;

--
-- Name: Device; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Device" ENABLE ROW LEVEL SECURITY;

--
-- Name: DevicePairing; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."DevicePairing" ENABLE ROW LEVEL SECURITY;

--
-- Name: NotificationJob; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."NotificationJob" ENABLE ROW LEVEL SECURITY;

--
-- Name: OtpCode; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."OtpCode" ENABLE ROW LEVEL SECURITY;

--
-- Name: Payment; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Payment" ENABLE ROW LEVEL SECURITY;

--
-- Name: Plan; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Plan" ENABLE ROW LEVEL SECURITY;

--
-- Name: PlatformSetting; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."PlatformSetting" ENABLE ROW LEVEL SECURITY;

--
-- Name: PushSubscription; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."PushSubscription" ENABLE ROW LEVEL SECURITY;

--
-- Name: Service; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Service" ENABLE ROW LEVEL SECURITY;

--
-- Name: Shop; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Shop" ENABLE ROW LEVEL SECURITY;

--
-- Name: ShopLogo; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."ShopLogo" ENABLE ROW LEVEL SECURITY;

--
-- Name: ShopSlugAlias; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."ShopSlugAlias" ENABLE ROW LEVEL SECURITY;

--
-- Name: Staff; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Staff" ENABLE ROW LEVEL SECURITY;

--
-- Name: StaffService; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."StaffService" ENABLE ROW LEVEL SECURITY;

--
-- Name: Subscription; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."Subscription" ENABLE ROW LEVEL SECURITY;

--
-- Name: TimeBlock; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."TimeBlock" ENABLE ROW LEVEL SECURITY;

--
-- Name: User; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."User" ENABLE ROW LEVEL SECURITY;

--
-- Name: WorkingDay; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."WorkingDay" ENABLE ROW LEVEL SECURITY;

--
-- Name: WorkingInterval; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public."WorkingInterval" ENABLE ROW LEVEL SECURITY;

--
-- Name: ShopSlugAlias alias_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY alias_delete ON public."ShopSlugAlias" FOR DELETE USING (("shopId" = public.app_current_shop()));


--
-- Name: ShopSlugAlias alias_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY alias_insert ON public."ShopSlugAlias" FOR INSERT WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: ShopSlugAlias alias_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY alias_read ON public."ShopSlugAlias" FOR SELECT USING (true);


--
-- Name: ShopSlugAlias alias_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY alias_update ON public."ShopSlugAlias" FOR UPDATE USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: Payment payment_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY payment_read ON public."Payment" FOR SELECT USING (("shopId" = public.app_current_shop()));


--
-- Name: Plan plan_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY plan_read ON public."Plan" FOR SELECT USING (true);


--
-- Name: Shop shop_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY shop_read ON public."Shop" FOR SELECT USING (true);


--
-- Name: Shop shop_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY shop_update ON public."Shop" FOR UPDATE USING ((id = public.app_current_shop())) WITH CHECK ((id = public.app_current_shop()));


--
-- Name: Subscription subscription_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY subscription_read ON public."Subscription" FOR SELECT USING (("shopId" = public.app_current_shop()));


--
-- Name: Appointment tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."Appointment" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: AuditLog tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."AuditLog" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: Customer tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."Customer" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: Device tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."Device" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: NotificationJob tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."NotificationJob" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: OtpCode tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."OtpCode" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: PushSubscription tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."PushSubscription" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: Service tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."Service" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: ShopLogo tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."ShopLogo" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: Staff tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."Staff" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: StaffService tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."StaffService" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: TimeBlock tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."TimeBlock" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: User tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."User" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: WorkingDay tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."WorkingDay" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- Name: WorkingInterval tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public."WorkingInterval" USING (("shopId" = public.app_current_shop())) WITH CHECK (("shopId" = public.app_current_shop()));


--
-- PostgreSQL database dump complete
--



-- Veri: migrationların eklediği zorunlu satırlar
INSERT INTO public."PlatformSetting" ("id", "phoneVerification") VALUES (1, false) ON CONFLICT DO NOTHING;

-- Prismanın migration kaydı: buraya kadar olanlar uygulanmış sayılır (prisma migrate deploy ile uyumlu)
CREATE TABLE IF NOT EXISTS public."_prisma_migrations" (
    "id"                    VARCHAR(36) PRIMARY KEY NOT NULL,
    "checksum"              VARCHAR(64) NOT NULL,
    "finished_at"           TIMESTAMPTZ,
    "migration_name"        VARCHAR(255) NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        TIMESTAMPTZ,
    "started_at"            TIMESTAMPTZ NOT NULL DEFAULT now(),
    "applied_steps_count"   INTEGER NOT NULL DEFAULT 0
);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, 'b37ff614562b342073baf21cedb5bdbabb5b96a16dc931e7052f0d900b76dc66', now(), '20261217000000_otp_kodlari', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, 'e6acd3ab7f6b603d5117d114230eea6f3222f5a034a3cbb824cb4365f3195645', now(), '20261217100000_ekran_eslestirme', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, 'bd4708053e27d02aa5c084201cbeb3ce11b3bb5d0c9244a927d392a7f270804f', now(), '20261217120000_bildirim_isci', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, '47b6b95c00f62914a20364151db54479ca0e790601fbb88fdefb46f8e51cdb63', now(), '20261217140000_super_admin', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, '7916450fcb899526e5c1f2d6b4ee582c65d6e1a50850b2ee263a9617400b369d', now(), '20261217160000_gecici_sifre', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, 'f86f50164070b704ed9302be8456fa83e703bbd1118cb18f92f02347c5dd6853', now(), '20261217190000_web_push', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, '6372f05103282123347c3706f9cd47613f1093081a8f8380640a84b0e955cef6', now(), '20261217223000_sms_yerine_bildirim', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, '49192413d444789f438454d8be049e4b43e137f70ba8566ec41ab5de689ef752', now(), '20261217230000_sms_parca', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, '99532c389092ecb13e3e3b84112652bd4cd8208309492eda739ef701205a370c', now(), '20261218100000_dukkan_sms_hakki', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, 'd987c3861b00bfc269819591dcf2be7560219f48d7f31e520ebdd8d38f3ac383', now(), '20261218120000_musteri_kanali', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, '52da93b4d1644f2ff7649c9786bd847d058d40d3a8cac6fe6b50db79b7f09118', now(), '20261218150000_platform_ayarlari', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, 'fc34fe2d096f5d451314d0b26b3d963fd61227d301ba473201635e08afc58c84', now(), '20261220030000_kapidan_gelen', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, '9f54befdfcdee236e160d802dbed7f0a3436c54acd213781e0993307e0395fde', now(), '20261220100000_logo_konum', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, '717ab5ff0a41e336c76de62861d8f13c0c00407e21c3434088c4d98145e37606', now(), '20261220120000_gece_mesaisi', now(), 1);
INSERT INTO public."_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (gen_random_uuid()::text, 'a64ccf7462934f038500cbcdb43d52345f831cd8a1ceba103dc289c6424d8661', now(), '20261220140000_ekran_gorunumu', now(), 1);
