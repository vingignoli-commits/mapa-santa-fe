// Conexión a la base compartida (Supabase).
// Con estos dos valores vacíos, el mapa funciona solo en el navegador de cada persona.
// La "anon / publishable key" es pública por diseño: la seguridad la dan las reglas
// definidas en supabase/esquema.sql (todos leen, solo los editores escriben).
export const SUPABASE_URL = '';
export const SUPABASE_ANON_KEY = '';
