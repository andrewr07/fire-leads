// Copy to config.js and fill in after the Supabase project exists.
// The anon key is PUBLIC by design — RLS denies anon every row, so shipping it
// in a static file is safe. No service-role key or Tracerfy token ever goes here.
export const SUPABASE_URL = "https://YOUR-PROJECT-ref.supabase.co";
export const SUPABASE_ANON_KEY = "YOUR-ANON-KEY";
