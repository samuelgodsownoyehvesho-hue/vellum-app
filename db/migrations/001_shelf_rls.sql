-- SHELF PostgreSQL / Supabase reference RLS & FTS SQL
-- Note: In the AI Studio Cloud SQL backend, Drizzle schema push manages tables/indexes
-- and Firebase Auth + Express middleware enforce owner/admin access control server-side.
-- Use this SQL when deploying directly to Supabase Postgres with Supabase Auth.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM store_admins
    WHERE uid = auth.uid()::text
  );
$$;

ALTER TABLE books ENABLE ROW LEVEL SECURITY;
ALTER TABLE links ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE book_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE my_list ENABLE ROW LEVEL SECURITY;

CREATE POLICY books_select_public ON books FOR SELECT USING (true);
CREATE POLICY books_write_admin ON books FOR ALL USING (is_admin()) WITH CHECK (is_admin());

CREATE POLICY links_select_public ON links FOR SELECT USING (true);
CREATE POLICY links_write_admin ON links FOR ALL USING (is_admin()) WITH CHECK (is_admin());

CREATE POLICY categories_select_public ON categories FOR SELECT USING (true);
CREATE POLICY categories_write_admin ON categories FOR ALL USING (is_admin()) WITH CHECK (is_admin());

CREATE POLICY book_categories_select_public ON book_categories FOR SELECT USING (true);
CREATE POLICY book_categories_write_admin ON book_categories FOR ALL USING (is_admin()) WITH CHECK (is_admin());

CREATE POLICY progress_owner_all ON progress
  FOR ALL USING (user_id = auth.uid()::text) WITH CHECK (user_id = auth.uid()::text);

CREATE POLICY my_list_owner_all ON my_list
  FOR ALL USING (user_id = auth.uid()::text) WITH CHECK (user_id = auth.uid()::text);
