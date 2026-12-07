-- CURRENT_DATE is UTC on the server: rows inserted 00:00–03:00 Baghdad got yesterday's date.
alter table public.vouchers alter column transaction_date set default ((now() at time zone 'Asia/Baghdad')::date);
