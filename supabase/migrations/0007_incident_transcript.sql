-- Store the raw ASR transcript on each scanner lead so extraction errors are
-- auditable (we can't otherwise see what Whisper heard — e.g. a mis-transcribed
-- street name that still passes the address regex). Nullable; feed sources (LAFD
-- poll) leave it null.
alter table incidents add column if not exists transcript text;
