CREATE TABLE customers (id TEXT PRIMARY KEY, data_json TEXT NOT NULL CHECK(json_valid(data_json)));
CREATE TABLE tradespeople (id TEXT PRIMARY KEY, data_json TEXT NOT NULL CHECK(json_valid(data_json)));
CREATE TABLE jobs (id TEXT PRIMARY KEY, data_json TEXT NOT NULL CHECK(json_valid(data_json)));
CREATE TABLE books_entries (id TEXT PRIMARY KEY, data_json TEXT NOT NULL CHECK(json_valid(data_json)));

CREATE INDEX idx_jobs_customer ON jobs(json_extract(data_json, '$.customerId'));
CREATE INDEX idx_books_date ON books_entries(json_extract(data_json, '$.date'));
