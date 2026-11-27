# Base compartida con Supabase

Con la base compartida, lo que dibujan o cargan los **editores** (puntos, terraplenes, categorías,
escenarios, capas) se guarda en Supabase y lo ve cualquiera que abra el mapa, al instante.
Quien no ingresa puede mirar y simular, pero sus cambios no se guardan para los demás.

## Configuración (una sola vez, ~10 minutos)

1. **Crear la cuenta y el proyecto**
   - Entrá a <https://supabase.com>, creá una cuenta gratis y tocá **New project**.
   - Nombre: `mapa-santa-fe`. Región: **South America (São Paulo)**. Guardá la contraseña de la base
     en un lugar seguro (no la vas a necesitar para el mapa).

2. **Crear las tablas y los permisos**
   - En el proyecto: **SQL Editor → New query**.
   - Pegá el contenido de [`supabase/esquema.sql`](supabase/esquema.sql).
   - En la última línea, reemplazá `TU_EMAIL@ejemplo.com` por tu email. Tocá **Run**.

3. **Crear tu usuario de editor**
   - **Authentication → Users → Add user → Create new user**.
   - Email (el mismo del paso 2) y una contraseña. Tildá **Auto Confirm User**.
   - Recomendado: en **Authentication → Sign In / Providers**, desactivá **Allow new users to sign up**
     para que nadie más pueda crearse una cuenta.

4. **Conectar el mapa**
   - **Project Settings → API** (o **Data API**). Copiá:
     - **Project URL** (algo como `https://abcd1234.supabase.co`)
     - **anon / publishable key** (la clave pública; **no** la `service_role` / secret)
   - Ponelos en [`js/config.js`](js/config.js) y subí el cambio (o pasáselos a quien mantiene el repo).

5. **Publicar los datos iniciales**
   - Abrí el mapa, tocá **Ingresar** arriba a la derecha y entrá con tu usuario.
   - Si tenías datos en tu navegador (por ejemplo terraplenes dibujados en otra copia), importalos antes
     con **Datos → Importar proyecto**.
   - En el aviso "La base compartida está vacía", tocá **Publicar los datos actuales**.

## Sumar más editores

1. **SQL Editor**: `insert into public.editores (email) values ('otra@persona.com');`
2. **Authentication → Users → Add user** con ese email y una contraseña, y pasásela a la persona.

Para quitar a alguien: `delete from public.editores where email = 'otra@persona.com';`

## Seguridad

- La clave pública (anon) está en el código a la vista de todos: es lo normal en Supabase. Lo que protege
  los datos son las reglas de `esquema.sql`: **todos pueden leer, solo los emails de `editores` pueden
  escribir**.
- Nunca pongas en el código la clave `service_role` / secret.
- Respaldos: cualquier editor puede bajar todo con **Datos → Exportar proyecto**.

## Detalles técnicos

- Tabla `elementos (coleccion, id, datos jsonb, actualizado, autor)`: una fila por punto, defensa,
  categoría, escenario o capa, más una fila `config/proyecto` (cero del hidrómetro, ingresos de agua,
  cota por defecto de las defensas).
- Solo se suben las filas que cambiaron. Los cambios de otros llegan por Realtime.
- La cota calculada con el modelo de elevación no se guarda (cada navegador la recalcula); la cota
  cargada a mano sí.
- Si dos editores cambian el mismo elemento a la vez, queda el último cambio guardado.
