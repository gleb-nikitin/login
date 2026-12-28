// A database as version 1.0.0 wrote it, with made-up data: one confirmed account with a password, an authenticator app
// and a session. Every later version must open it and go on (R-RST). Never written again by newer code.

/** The secret file and the session that belong to it: made for this test and worth nothing elsewhere. */
export const secretFile = "{\"version\":1,\"key\":\"DqxPj0Orp7xoICH6XNoEDQuU6sd7fsyQKWB9v8IYSmo\"}\n";
export const at = 1767225600000;
export const refresh = "ses_01kdvdna00wd68dvzagmn9bm2n.0.03BWwjedQ0-M7Wp1qGZN1tLAvF3GT-kBGYnQ3YTaVvk.m2kh10YuhFEiPVc1OT58OzKUJEkCjNZrs-d9p8rVevs";
export const device = "a0TfV0RqMTXYAGuFCPbxxwkFIFoUo9ptrTCLG2yxbcs";
export const appSecret = "EIJMYDDIYSROFI6PBP4GVV2IDQDPJ7CB";

export const dump = `
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE migrations (number INTEGER PRIMARY KEY, sha256 TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT;
INSERT INTO migrations VALUES(1,'be0c304cc77aa4efc6cea5745bc9a82a52590d3a945fa7fd9af01c402d9f228b',1767225600000);
INSERT INTO migrations VALUES(2,'2eb5238947796ddbd16d0f53db0804be18151031fac3056373dd8fa030c65718',1767225600000);
INSERT INTO migrations VALUES(3,'1eea8061deba43550fcaa1dfe7ad599c35c3de80a05cd126c25f7a2ac667ef31',1767225600000);
INSERT INTO migrations VALUES(4,'458a3c7218a1c7be8e92d34cf7c82e8500efe0d74f63206352aa674f134d0e38',1767225600000);
INSERT INTO migrations VALUES(5,'ec40b4619c2161bf620e235abb97c7b2b6ebe497002806a5a32e2aa50e682b1b',1767225600000);
INSERT INTO migrations VALUES(6,'d04c1042048584cc5d1f6bbb59d5f94b9c96e3823c548317651ebe9a01a3c1c6',1767225600000);
INSERT INTO migrations VALUES(7,'098cfe239f203aa9e3bdc2fc4f24c8b6c17199f1b922e06b24da928ebbb67406',1767225600000);
INSERT INTO migrations VALUES(8,'ee9020ca2d3c8cff155fd6dded93ea7b48fcf9e38dc9358f87782f6c3c44b73c',1767225600000);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
INSERT INTO meta VALUES('first_start_at','1767225600000');
INSERT INTO meta VALUES('told_new','1');
INSERT INTO meta VALUES('tidied_at','1767225600000');
CREATE TABLE accounts (
    id TEXT PRIMARY KEY, email TEXT, email_norm TEXT UNIQUE, name TEXT,
    confirmed_at INTEGER, first_in_at INTEGER, changed_hands_at INTEGER, blocked_at INTEGER,
    closed_at INTEGER, delete_at INTEGER, deleted_at INTEGER, operator_since INTEGER, guarded_since INTEGER,
    clean_on_proof INTEGER NOT NULL DEFAULT 0, created_at INTEGER, utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, utm_term TEXT, utm_content TEXT,
  referrer TEXT, signup_app TEXT, signup_way TEXT
  ) STRICT;
INSERT INTO accounts VALUES('usr_01kdvdna00j9ebkp0p6xsc8rcv','rita@company.com','rita@company.com',NULL,1767225600000,1767225600000,NULL,NULL,NULL,NULL,NULL,NULL,NULL,0,1767225600000,NULL,NULL,NULL,NULL,NULL,NULL,'phone','password');
CREATE TABLE passwords (
    account_id TEXT PRIMARY KEY REFERENCES accounts (id), hash TEXT NOT NULL, common INTEGER, set_at INTEGER NOT NULL
  ) STRICT;
INSERT INTO passwords VALUES('usr_01kdvdna00j9ebkp0p6xsc8rcv','$argon2id$v=19$m=65536,t=3,p=1$7ZiLvgocM2E67bgQLmONNHO48uzgUgL5LpryVayizRQ$o+eR1FdvJ/q0hF+TsoVF7a2vWPEjpBvaE9kQrw4Ekzo',0,1767225600000);
CREATE TABLE sign_ins (
    id TEXT PRIMARY KEY, secret_digest TEXT NOT NULL, app TEXT NOT NULL, version INTEGER NOT NULL, intent TEXT NOT NULL,
    session_id TEXT, device_id TEXT NOT NULL, browser_id TEXT, network_digest TEXT NOT NULL, account_id TEXT, email_enc TEXT,
    way TEXT NOT NULL, ask TEXT, given TEXT NOT NULL, provider TEXT, subject TEXT, vouched INTEGER, nonce_digest TEXT,
    challenge TEXT, return_to TEXT, utm_source TEXT, utm_medium TEXT, utm_campaign TEXT, utm_term TEXT, utm_content TEXT,
  referrer TEXT, signup_app TEXT, signup_way TEXT,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ended_at INTEGER, "end" TEXT
  ) STRICT;
INSERT INTO sign_ins VALUES('sin_01kdvdna00y188jpqy85wzy0w8','93dIVX7edd8-5c1EUD45U_46h3CClF9RH7JtBnKhgaw','phone',1,'sign-up',NULL,'dev_01kdvdna00kz5js56w2v9bkwz6',NULL,'mLZQxUnViPrmpv40J6hCxLQMZ2UdLVNahrFzJOWrqS8','usr_01kdvdna00j9ebkp0p6xsc8rcv',NULL,'password',NULL,'{"password":true,"common":false,"offer":"confirm_email"}',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1767225600000,1767227400000,1767225600000,'done');
CREATE TABLE mail_actions (
    id TEXT PRIMARY KEY, purpose TEXT NOT NULL, email_norm TEXT NOT NULL, account_id TEXT, sign_in_id TEXT, session_id TEXT,
    app TEXT NOT NULL, device_id TEXT, link_digest TEXT NOT NULL UNIQUE, code_digest TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, spent_at INTEGER, void_at INTEGER
  ) STRICT;
INSERT INTO mail_actions VALUES('mal_01kdvdna001js6dpy88hqe2p0d','confirm','rita@company.com','usr_01kdvdna00j9ebkp0p6xsc8rcv',NULL,'ses_01kdvdna00wd68dvzagmn9bm2n','phone','dev_01kdvdna00kz5js56w2v9bkwz6','FVT9MX1QEJgVthjO0_qB8pT-JdPApeRhWgBKtDp91m4','8v0MFOQWDOAlVudhkk8_L_i2Wp9BWF0mb12Ijzchy_4',0,1767225600000,1767312000000,1767225600000,NULL);
CREATE TABLE sessions (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts (id), app TEXT NOT NULL, kind TEXT NOT NULL,
    device_id TEXT, browser_id TEXT, label TEXT NOT NULL, way TEXT NOT NULL, version INTEGER NOT NULL,
    signed_in_at INTEGER NOT NULL, used_at INTEGER NOT NULL, proved_at INTEGER, proved_by TEXT, strong_at INTEGER,
    generation INTEGER NOT NULL DEFAULT 0, family_digest TEXT, refresh_digest TEXT, access_digest TEXT, access_until INTEGER,
    refreshed_at INTEGER, cookie_digest TEXT, pass_id TEXT, ended_at INTEGER, "end" TEXT
  ) STRICT;
INSERT INTO sessions VALUES('ses_01kdvdna00wd68dvzagmn9bm2n','usr_01kdvdna00j9ebkp0p6xsc8rcv','phone','installed','dev_01kdvdna00kz5js56w2v9bkwz6',NULL,'phone','password',1,1767225600000,1767225600000,1767225600000,'{"password":true}',NULL,0,'3UWQFIOI31sjCPH1vt1EvW0tnsPiS5VDxUcbrBMZ-v8','YWzRImRYtTrzoq8EHPhdpIpSQpXxZ2G6SSARxvm9W9Q','ePjli-Bw4Bkmwctp3Ciij2tQIR_eeBNVHITQcrvtVFs',1767226200000,NULL,NULL,NULL,NULL,NULL);
CREATE TABLE app_users (app TEXT NOT NULL, account_id TEXT NOT NULL, PRIMARY KEY (app, account_id)) STRICT, WITHOUT ROWID;
INSERT INTO app_users VALUES('phone','usr_01kdvdna00j9ebkp0p6xsc8rcv');
CREATE TABLE devices (id TEXT PRIMARY KEY, token_digest TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL) STRICT;
INSERT INTO devices VALUES('dev_01kdvdna00kz5js56w2v9bkwz6','H2HyDnPkuYCYEigNhhJ2jmDakJf6iLItpH3qw_6dgW4',1767225600000,1767225600000);
CREATE TABLE known (
    device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts (id),
    since INTEGER NOT NULL, PRIMARY KEY (device_id, account_id)
  ) STRICT;
INSERT INTO known VALUES('dev_01kdvdna00kz5js56w2v9bkwz6','usr_01kdvdna00j9ebkp0p6xsc8rcv',1767225600000);
CREATE TABLE tries (what TEXT NOT NULL, subject_digest TEXT NOT NULL, network_digest TEXT, known INTEGER NOT NULL, at INTEGER NOT NULL) STRICT;
INSERT INTO tries VALUES('account','V2z55vEQ6J_9iv2B78BSwoCEp3cVqzwdf5HenX6xeG4','V2z55vEQ6J_9iv2B78BSwoCEp3cVqzwdf5HenX6xeG4',0,1767225600000);
CREATE TABLE outbox (
    id TEXT PRIMARY KEY, action_id TEXT, letter TEXT NOT NULL, to_enc TEXT NOT NULL, data_enc TEXT NOT NULL,
    next_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL, sent_at INTEGER, dropped_at INTEGER
  ) STRICT;
INSERT INTO outbox VALUES('out_01kdvdna00sqfwqe827rbdkcz6','mal_01kdvdna001js6dpy88hqe2p0d','code','','',1767225660000,1,1767312000000,1767225600000,NULL);
INSERT INTO outbox VALUES('out_01kdvdna00yw714sqq1aazwxfb',NULL,'way-changed','6aAtd7aJS5K2dl1eV0hzNkm7z5dvQQaExEelZcAzptjnAfzxE7Qe8JpVf4k','M-m70gKdZieft8wINBeo2M1jrIjpmj8i03UlXv8LlacFAtzsaUBaRGxlv1Ki2o7jLt3jxOfxkabvk2INThUR-uJsnw1x',1767225600000,0,1767312000000,NULL,NULL);
CREATE TABLE activity (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, session_id TEXT, by TEXT NOT NULL, detail TEXT
  ) STRICT;
INSERT INTO activity VALUES('act_01kdvdna00rhgbafrm9a3sn3ss','usr_01kdvdna00j9ebkp0p6xsc8rcv',1767225600000,'account-made',NULL,'user',NULL);
INSERT INTO activity VALUES('act_01kdvdna00569nrjrhja5yb740','usr_01kdvdna00j9ebkp0p6xsc8rcv',1767225600000,'signed-in','ses_01kdvdna00wd68dvzagmn9bm2n','user',NULL);
INSERT INTO activity VALUES('act_01kdvdna00rd1796v6c2m54sm2','usr_01kdvdna00j9ebkp0p6xsc8rcv',1767225600000,'address-confirmed',NULL,'user',NULL);
INSERT INTO activity VALUES('act_01kdvdna001g8jf0z6997vns5d','usr_01kdvdna00j9ebkp0p6xsc8rcv',1767225600000,'app-added',NULL,'user',NULL);
CREATE TABLE changes (
    n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, account_id TEXT NOT NULL, session_id TEXT, detail TEXT
  ) STRICT;
INSERT INTO changes VALUES(1,1767225600000,'new','usr_01kdvdna00j9ebkp0p6xsc8rcv',NULL,NULL);
INSERT INTO changes VALUES(2,1767225600000,'address','usr_01kdvdna00j9ebkp0p6xsc8rcv',NULL,NULL);
CREATE TABLE followers (app TEXT PRIMARY KEY, after_n INTEGER NOT NULL, asked_at INTEGER NOT NULL) STRICT;
CREATE TABLE replaceable (account_id TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
CREATE TABLE browsers (id TEXT PRIMARY KEY, cookie_digest TEXT NOT NULL UNIQUE, account_id TEXT, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL) STRICT;
CREATE TABLE trips (
    id TEXT PRIMARY KEY, address_digest TEXT NOT NULL, app TEXT NOT NULL, state TEXT NOT NULL, purpose TEXT NOT NULL,
    session_id TEXT, pass_id TEXT, path TEXT, code_digest TEXT, expires_at INTEGER NOT NULL, spent_at INTEGER, traded_at INTEGER
  ) STRICT;
CREATE TABLE passes (
    id TEXT PRIMARY KEY, digest TEXT NOT NULL, account_id TEXT NOT NULL, from_session TEXT NOT NULL, app TEXT NOT NULL, path TEXT,
    browser_id TEXT, over_session TEXT, expires_at INTEGER NOT NULL, held_until INTEGER, taken_at INTEGER, code_digest TEXT,
    session_id TEXT, dead_at INTEGER
  ) STRICT;
CREATE TABLE authenticators (
    account_id TEXT PRIMARY KEY REFERENCES accounts (id), secret_enc TEXT NOT NULL, next_enc TEXT, confirmed_at INTEGER,
    second_step INTEGER NOT NULL DEFAULT 0, used_step INTEGER, added_at INTEGER NOT NULL
  ) STRICT;
INSERT INTO authenticators VALUES('usr_01kdvdna00j9ebkp0p6xsc8rcv','NE_PYnzbMhDwVhQMqDGz9dBLx0LigcMI2doNTlKWJZJbqDNZkWArF1yWSHWxJqW4mt85MBLhh_PJ0iXF',NULL,1767225600000,0,58907519,1767225600000);
CREATE TABLE passkeys (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts (id), public_key TEXT NOT NULL, counter INTEGER NOT NULL,
    transports TEXT NOT NULL, label TEXT NOT NULL, added_at INTEGER NOT NULL, used_at INTEGER
  ) STRICT;
CREATE TABLE challenges (
    digest TEXT PRIMARY KEY, purpose TEXT NOT NULL, sign_in_id TEXT, session_id TEXT, expires_at INTEGER NOT NULL, spent_at INTEGER
  ) STRICT, WITHOUT ROWID;
CREATE TABLE undos (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts (id), email_enc TEXT NOT NULL, email_norm TEXT NOT NULL,
    link_digest TEXT NOT NULL UNIQUE, changed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, void_at INTEGER
  ) STRICT;
CREATE TABLE ties (
    provider TEXT NOT NULL, subject TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts (id), email TEXT,
    vouched INTEGER NOT NULL, added_at INTEGER NOT NULL, revoke_enc TEXT, PRIMARY KEY (provider, subject)
  ) STRICT, WITHOUT ROWID;
CREATE TABLE revocations (
    id TEXT PRIMARY KEY, revoke_enc TEXT NOT NULL, next_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0
  ) STRICT;
CREATE TABLE recoveries (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts (id), email_enc TEXT NOT NULL, email_norm TEXT NOT NULL,
    note TEXT NOT NULL, asked_at INTEGER NOT NULL, due_at INTEGER NOT NULL, stopped_at INTEGER, done_at INTEGER
  ) STRICT;
DELETE FROM sqlite_sequence;
INSERT INTO sqlite_sequence VALUES('changes',2);
CREATE INDEX mail_actions_sign_in ON mail_actions (sign_in_id);
CREATE INDEX mail_actions_session ON mail_actions (session_id);
CREATE INDEX mail_actions_email ON mail_actions (email_norm);
CREATE INDEX mail_actions_account ON mail_actions (account_id);
CREATE INDEX sessions_account ON sessions (account_id);
CREATE UNIQUE INDEX sessions_access ON sessions (access_digest);
CREATE UNIQUE INDEX sessions_cookie ON sessions (cookie_digest);
CREATE INDEX tries_count ON tries (what, subject_digest, known, at);
CREATE INDEX outbox_due ON outbox (next_at) WHERE sent_at IS NULL AND dropped_at IS NULL;
CREATE INDEX activity_account ON activity (account_id, at);
CREATE INDEX sessions_browser ON sessions (browser_id);
CREATE INDEX passkeys_account ON passkeys (account_id);
CREATE INDEX undos_email ON undos (email_norm);
CREATE INDEX undos_account ON undos (account_id);
CREATE INDEX ties_account ON ties (account_id);
CREATE INDEX recoveries_email ON recoveries (email_norm);
CREATE INDEX recoveries_account ON recoveries (account_id);
COMMIT;
`;
