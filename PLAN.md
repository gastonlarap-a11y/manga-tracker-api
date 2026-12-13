# Manga Tracker — Plan de implementación

**Versión:** 2.1 (reconciliada con el repo real; ver `docs/GUIA-IMPLEMENTACION.md` para el paso a paso)
**Fecha:** julio 2026

> **Nota de reconciliación (v2.1):** el scaffold de `manga-tracker-api` ya está más avanzado que
> los ejemplos de código de la v2.0. Manda el repo real: `OpenAPIHono` + `createRoute` + Zod,
> `src/config.ts` como único lector de env, `src/db/client.ts`, y Prisma 7 con el generador nuevo
> `prisma-client`. Los bloques de código de abajo fueron corregidos para reflejarlo.

> **Estado (oct 2026): todas las fases en uso.** Este documento es el plan con el que se
> construyó, y queda como registro de las decisiones; el estado vivo está en el `AGENTS.md` de
> cada repo. Lo que cambió desde julio:
> - Se instala con **`manga-tracker-desktop`** (macOS Apple Silicon y Windows x64, desde GitHub
>   Releases): copia el backend con su propio Bun, lo registra como servicio del sistema y
>   muestra el dashboard. El LaunchAgent a mano de la Fase 3 quedó para desarrollo.
> - La extensión está publicada en la **Chrome Web Store** (aprobada el 2026-08-10).
> - El sync usa **MongoDB Atlas M0** desde el 2026-08-31 (antes Azure DocumentDB; el driver no
>   cambió).
> - Desde v0.1.19 (2026-10-01) la biblioteca es una proyección mantenida por triggers y el
>   dashboard la pide paginada: pensada para 10 000 series y un millón de lecturas.

## Objetivo

Herramienta local en macOS y Windows que trackea automáticamente qué manga/manhwa se lee en cualquier sitio, en qué capítulo, y sobrevive al cambio de servidor de esos sitios. Datos en SQLite local, sin dependencia de servicios externos (el sync a un MongoDB propio es opcional).

## Constraints críticos

1. **Backend siempre disponible sin acción manual del usuario.** LaunchAgent con `RunAtLoad` y `KeepAlive`. Se instala apenas el backend es funcional (Fase 3), no al final.
2. **Standalone.** Tres repos separados: `manga-tracker-api`, `manga-tracker-extension`, `manga-tracker-dashboard`. Sin monorepo.
3. **Tipos duplicados manualmente entre API y extensión.** Al tocar un contrato en la API, actualizar en la extensión en el mismo commit.
4. **Adapter oficial de Prisma.** `@prisma/adapter-libsql`, no adapters de comunidad. `better-sqlite3` no funciona en Bun.

## Stack (versiones pineadas a julio 2026)

| Componente             | Versión | Uso                                                                       |
| ---------------------- | ------- | ------------------------------------------------------------------------- |
| Bun                    | 1.3.14  | Runtime + package manager                                                 |
| Hono                   | 4.x     | HTTP framework                                                            |
| Prisma                 | 7.x     | ORM                                                                       |
| @prisma/adapter-libsql | latest  | Único adapter oficial soportado en Bun                                    |
| SQLite                 | 3.46+   | DB (archivo local)                                                        |
| React                  | 19      | Extension popup + dashboard                                               |
| Vite                   | 8       | Bundler (con Rolldown)                                                    |
| WXT                    | 0.20.x  | Framework para la extensión (CLI con soporte Bun, manifest generado, HMR) |
| Manifest V3            | —       | Único soportado por Chrome desde ago 2026                                 |

## Arquitectura

Tres componentes que corren en la Mac local:

**Backend API** (`manga-tracker-api`, puerto 5150)
Hono + Prisma + SQLite. Bind a `127.0.0.1` (no `0.0.0.0`). Recibe eventos de lectura, sirve endpoints REST, sirve el dashboard como estáticos.

**Extensión** (`manga-tracker-extension`, MV3)
Service worker (comunicación con backend), content script (detección de manga/capítulo), popup React (estado + calibración manual), overlay (calibración por click cuando la heurística falla).

**Dashboard** (`manga-tracker-dashboard`)
React 19 + Jotai + Vite. Build estático servido desde el backend en `/`. Al vivir en el mismo origen que la API (`http://localhost:5150`), no dispara el permiso Local Network Access de Chrome 142+.

**LaunchAgent**
`~/Library/LaunchAgents/com.mangatracker.plist`. Ejecuta el binario compilado del backend con `KeepAlive` + `RunAtLoad`. Backend arranca al login, se reinicia solo si crashea.

## Modelo de datos (schema.prisma)

```prisma
generator client {
  provider = "prisma-client"          // Prisma 7: generador nuevo (ESM, sin engine binario)
  output   = "../src/generated/prisma"
}

datasource db {
  provider = "sqlite"
  // En Prisma 7 la URL vive en prisma.config.ts (env("DATABASE_URL")); en runtime la conexión
  // pasa por @prisma/adapter-libsql en src/db/client.ts. Ya NO hace falta previewFeatures.
}

model Manga {
  id             String         @id @default(uuid())
  canonicalName  String
  normalizedSlug String         @unique
  coverUrl       String?        // og:image reportada por la extensión con cada evento
  status         String         @default("reading") // reading | on_hold | completed | dropped (manual)
  tags           String         @default("[]")      // tags manuales, JSON de strings
  createdAt      DateTime       @default(now())
  events         ReadingEvent[]
}

model ReadingEvent {
  id            String   @id @default(uuid())
  mangaId       String
  chapterLabel  String   // Texto original: "Cap. 130.5", "Chapter 12", etc.
  chapterNumber Float?   // Parseado a número para ordenar. Null si no se pudo parsear.
  sourceUrl     String   // URL completa del capítulo
  sourceDomain  String   // "olympusxyz.com"
  readAt        DateTime @default(now())
  manga         Manga    @relation(fields: [mangaId], references: [id], onDelete: Cascade)

  @@index([mangaId, readAt(sort: Desc)])
}

model SiteAdapter {
  id              String   @id @default(uuid())
  domain          String   @unique
  titleSelector   String
  chapterSelector String?
  chapterUrlRegex String?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
}
```

### Por qué append-only

`ReadingEvent` es un log de eventos, no un campo mutable en `Manga`. Beneficios:

- Errores de detección se recuperan sin perder datos previos.
- El "último capítulo por manga" es una vista derivada (`GROUP BY mangaId, MAX(readAt)`), no un campo que hay que mantener consistente.
- Historial y estadísticas naturales sin diseño adicional.

### Por qué `normalizedSlug` único

`normalizeSlug()` lowercase + sin acentos + sin caracteres especiales + sin sufijos ("manga", "manhwa", "comic"). Deduplica automáticamente cuando el mismo manga se lee desde dos sitios con nombres levemente distintos. La búsqueda en `POST /api/events` es siempre por `normalizedSlug`, nunca por `canonicalName`.

## Flujo de datos

**Lectura típica** (todo automático, <100ms):

1. Content script chequea si el dominio tiene adapter guardado (`GET /api/adapters/:domain`).
2. Extrae `mangaName + chapterLabel` con el adapter o con heurística default.
3. Service worker envía `POST /api/events`.
4. Backend normaliza el nombre, deduplica el `Manga`, inserta el `ReadingEvent`.

**Primera visita a un sitio** (5-10 seg de intervención una sola vez):

1. Extensión pide permiso para el dominio vía `chrome.permissions.request()`.
2. Intenta heurística; si confianza < 0.7, muestra overlay de calibración.
3. Dos clicks (título + capítulo) → guarda `SiteAdapter`.
4. Próximas visitas: automáticas.

**Cambio de servidor** (sin acción manual):

- `Manga` y `ReadingEvent` sobreviven porque no dependen del dominio.
- Nuevo dominio → onboarding automático → `mangaName` normalizado matchea `Manga` existente → nuevo evento se vincula al mismo `Manga`.

## Plan por fases

Las fases 1-3 son bloque de setup: backend levantado, datos persistentes, ejecución automática. Después (Fases 4+) todo el trabajo es sobre la extensión y features, sin volver a tocar operación.

### Fase 1 — Backend con `/health` y CORS

Estado inicial (YA hecho en el repo): dependencias instaladas (`hono`, `@hono/zod-openapi`,
`@hono/swagger-ui`, `@prisma/client`, `@prisma/adapter-libsql`, `zod`), app construida con
`OpenAPIHono`, `/openapi.json` + `/docs`, y el slice `health` que responde `{ status: "ok" }`.

Estado en `src/index.ts` (toda ruta se define con `createRoute` + Zod, NO `Hono` plano):

- **Bind a `127.0.0.1`** — hecho (`hostname: "127.0.0.1"` en el `export default`).
- Puerto fijo `5150` — hecho (default en `src/config.ts`).
- `hono/cors` — allowlist con `http://127.0.0.1:5150`, `http://localhost:5150` y
  `chrome-extension://cfjiinlnepkmlaafdclmlpjbmpofplop` (id fijo de la extensión, ver Fase 4).
- Módulos montados bajo el prefijo `/api` — hecho (`health` queda en `/health`).

**Verificación:** `curl http://localhost:5150/health` responde `{ "status": "ok" }`, y solo desde
la propia Mac (127.0.0.1).

Docs: https://hono.dev/docs/getting-started/bun · https://hono.dev/docs/middleware/builtin/cors

### Fase 2 — Modelo de datos + endpoints CRUD

> **Estado (jul 2026): hecha.** Los cuatro slices (`events`, `library`, `adapters`,
> `duplicates`) están implementados con sus tests, más `src/lib/` (normalize + similarity).

1. Escribir `prisma/schema.prisma` con los tres modelos (ver sección "Modelo de datos").
2. Configurar `.env` con `DATABASE_URL="file:./data/mangatracker.db"`.
3. Migración inicial:

   ```bash
   mkdir -p data
   bunx prisma migrate dev --name init
   ```
4. `src/db/client.ts` (YA existe; lee la URL vía `src/config.ts`, único lector de env):

   ```typescript
   import { PrismaLibSql } from "@prisma/adapter-libsql";
   import { config } from "../config";
   import { PrismaClient } from "../generated/prisma/client";

   const adapter = new PrismaLibSql({ url: config.databaseUrl });
   export const prisma = new PrismaClient({ adapter });
   ```

   > Verificado (jul 2026): el nombre exportado por `@prisma/adapter-libsql` es `PrismaLibSql`
   > — el repo ya lo importa así y `bun run typecheck` pasa.
5. Endpoints, agrupados en **vertical slices** (`src/modules/<feature>/` con
   `*.routes.ts` + `*.service.ts` + `*.test.ts`; las rutas solo validan/mapean, la lógica va al
   servicio):
   - **`events/`** → `POST /api/events` — recibe lectura, deduplica `Manga` por `normalizedSlug`,
     inserta evento (append-only; nunca hace retroceder el progreso). Excepción única: un
     capítulo YA presente en la historia del manga (releídas/recargas) devuelve el evento
     existente (200) en vez de appendear — solo capítulos nuevos crean filas.
   - **`library/`** → `GET /api/library` (progreso alcanzado = `MAX(chapterNumber)` + última
     actividad), `GET /api/mangas/:id/history`, `PUT /api/mangas/:id` (corrige solo el
     `canonicalName` visible; NO toca `normalizedSlug`).
   - **`adapters/`** → `GET /api/adapters/:domain`, `POST /api/adapters` (upsert por `domain`).
   - **`duplicates/`** → `GET /api/duplicates` + `POST /api/duplicates/merge` · `/unmerge` ·
     `/dismiss` (unión por alias, sin mover events; ver Fase 9).
6. `src/lib/normalize.ts` con `normalizeSlug(name)` y `parseChapterNumber(label)` (utils puras,
   con sus tests). El número de capítulo lo deriva el servidor, no el cliente.

**Cada slice se entrega con su `*.test.ts`** (el proyecto exige tests por feature).

**Verificación:** insertar 3 eventos con `curl`, `GET /api/library` devuelve un manga con último capítulo correcto.

Docs: https://www.prisma.io/docs/orm/overview/databases/sqlite · https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7

### Fase 3 — LaunchAgent (backend automático)

> **Estado (jul 2026): hecha.** Instalado y validado (health + kill/auto-restart). Nota: el
> binario de bun viene de mise (`~/.local/share/mise/installs/bun/latest/bin/bun`), no de
> Homebrew. Ver `.claude/skills/deploy/`.
>
> **Desde agosto 2026** el servicio lo registra `manga-tracker-desktop`, con el Bun que trae su
> payload y un launcher que lee la credencial del sync del Keychain; este LaunchAgent a mano
> quedó para la máquina de desarrollo.

**Este es el paso que resuelve el "no quiero estar levantando nada".** Se hace ahora, no al final.

> **Decisión (v2.1): correr Bun directo, sin compilar.** `bun build --compile` con Prisma +
> `@prisma/adapter-libsql` NO está certificado como estable (bindings nativos + cliente generado
> que está gitignored). El LaunchAgent ejecuta `bun run src/index.ts` desde el repo. Bun ya está
> instalado en la Mac.

1. Preparar la base de datos de producción en la carpeta estándar de macOS (user-writable, a
   diferencia de `/Applications`):

   ```bash
   mkdir -p ~/Library/Application\ Support/MangaTracker ~/Library/Logs/MangaTracker
   DATABASE_URL="file:$HOME/Library/Application Support/MangaTracker/mangatracker.db" \
     bunx --bun prisma migrate deploy
   ```

2. La configuración de producción (ruta de la DB y puerto) se pasa por `EnvironmentVariables` del
   propio LaunchAgent (paso 3), así producción usa su base sin tocar el `.env` de desarrollo.

3. Crear `~/Library/LaunchAgents/com.mangatracker.plist`:

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
     "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
     <key>Label</key><string>com.mangatracker</string>
     <key>ProgramArguments</key>
     <array>
       <string>/opt/homebrew/bin/bun</string>   <!-- ruta absoluta de bun: `which bun` -->
       <string>run</string>
       <string>src/index.ts</string>
     </array>
     <key>WorkingDirectory</key><string>/Users/gaston/Documents/Git/manga-tracker-api</string>
     <key>EnvironmentVariables</key>
     <dict>
       <key>DATABASE_URL</key><string>file:/Users/gaston/Library/Application Support/MangaTracker/mangatracker.db</string>
       <key>PORT</key><string>5150</string>
     </dict>
     <key>RunAtLoad</key><true/>
     <key>KeepAlive</key><true/>
     <key>StandardOutPath</key><string>/Users/gaston/Library/Logs/MangaTracker/out.log</string>
     <key>StandardErrorPath</key><string>/Users/gaston/Library/Logs/MangaTracker/err.log</string>
   </dict>
   </plist>
   ```

4. Cargar (forma moderna; `launchctl load` sigue funcionando como alternativa):

   ```bash
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.mangatracker.plist
   ```

**Verificación:**

- `curl http://localhost:5150/health` responde.
- Matar el proceso a mano (`pkill -f 'bun run src/index.ts'`) → launchd lo reinicia solo en 1-2 seg.
- Reiniciar la Mac → sin abrir nada, `curl` responde.

**Workflow de desarrollo posterior:** durante iteración activa, sacar el LaunchAgent temporalmente para no colisionar con el puerto:

```bash
launchctl bootout gui/$(id -u)/com.mangatracker    # libera el 5150
bun run dev                                         # dev con hot-reload (usa .env / dev.db)
# ... trabajar ...
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.mangatracker.plist  # volver a producción
```

**Al publicar cambios del backend** (no hay paso de compilación):

```bash
# Si hubo migración nueva, aplicarla a la DB de producción primero:
DATABASE_URL="file:$HOME/Library/Application Support/MangaTracker/mangatracker.db" \
  bunx --bun prisma migrate deploy
launchctl kickstart -k gui/$(id -u)/com.mangatracker    # reinicia el servicio
```

Docs: https://www.launchd.info/ · https://bun.sh/docs/runtime/http/server

#### Fase 3, en Windows (Task Scheduler)

> **Por qué no un Windows Service:** `sc.exe` exige que el binario implemente el protocolo de
> control del SCM (`StartServiceCtrlDispatcher`); `bun.exe` no lo hace, y `sc create` apuntando a
> él falla al arrancar con el Error 1053. Es exactamente el problema que resuelven NSSM/WinSW
> embarcando un shim — pero este repo evita dependencias nuevas cuando puede. **Task Scheduler**
> no exige ese protocolo (supervisa un PID como cualquier lanzador de procesos) y es, en la
> práctica, el análogo más cercano a un LaunchAgent: mismo `RunAtLoad` (trigger "at log on" del
> usuario) y mismo `KeepAlive` (`RestartOnFailure`).
>
> `deploy/lib/windows.ts` asume que esta tarea ya existe (`reloadService` hace `schtasks /End` +
> `/Run`), igual que `deploy.ts` en Mac asume que el LaunchAgent ya está instalado.

> **Vía rápida:** en una máquina Windows nueva, con Bun instalado, este repo clonado + `bun
> install`, y `az login` ya hecho, `bun run setup:windows` (`deploy/bootstrap-windows.ts`) hace
> todo lo de abajo por vos: provisiona el vault, prepara las carpetas, siembra `prod.env`,
> registra la tarea (`installTask` en `deploy/lib/windows.ts` — mismo XML que el paso 2, con `/F`
> para poder re-correrlo sin que falle si ya existe), tira `bun run deploy --with-env`, y clona +
> instala + compila `manga-tracker-dashboard` y `manga-tracker-extension` como repos hermanos. El
> único paso que deja manual es cargar la extensión "unpacked" en Chrome — no hay forma de
> automatizarlo sin políticas de registro de Windows, e imprime la ruta exacta al terminar.
>
> Los pasos de abajo son el detalle manual — la referencia de qué hace el script por dentro, y el
> fallback si algo falla a mitad de camino.

1. Preparar la carpeta de datos y la base de producción (equivalente a
   `~/Library/Application Support/MangaTracker`):

   ```powershell
   New-Item -ItemType Directory -Force -Path "$env:LOCALAPPDATA\MangaTracker\logs" | Out-Null
   $env:DATABASE_URL = "file:$($env:LOCALAPPDATA -replace '\\','/')/MangaTracker/mangatracker.db"
   bunx --bun prisma migrate deploy
   ```

2. Crear `MangaTracker-task.xml` (ajustar `UserId`, la ruta absoluta de `bun.exe` — `Get-Command
   bun` — y `WorkingDirectory` al checkout real). **`ExecutionTimeLimit` tiene que ser `PT0S`**:
   el default de Task Scheduler es matar la tarea a las 72 horas, que es exactamente el tipo de
   corte silencioso que un backend que corre indefinidamente no puede tener. El redirect de
   stdout/stderr va envuelto en `cmd.exe /c "..."` porque `Actions/Exec` no interpreta `>>` por sí
   solo:

   ```xml
   <?xml version="1.0" encoding="UTF-16"?>
   <Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
     <RegistrationInfo>
       <Description>Manga Tracker backend (Bun + Hono), started at logon and kept alive.</Description>
     </RegistrationInfo>
     <Triggers>
       <LogonTrigger>
         <Enabled>true</Enabled>
         <UserId>DESKTOP-XXXX\gaston</UserId>
       </LogonTrigger>
     </Triggers>
     <Principals>
       <Principal id="Author">
         <UserId>DESKTOP-XXXX\gaston</UserId>
         <!-- S4U, NO InteractiveToken: S4U corre en la sesión 0, sin consola. InteractiveToken
              corre en la sesión del usuario y el cmd.exe de abajo abre una ventana negra visible
              que, al cerrarla, mata el backend (LastTaskResult 0xC000013A + ^C en err.log). S4U
              además sigue corriendo con la sesión cerrada. Registrarlo exige terminal elevada, y
              eso deja la tarea propiedad de Administradores con el usuario en solo lectura: hay
              que devolverle el permiso con icacls (paso 3). El <SecurityDescriptor> del propio
              XML NO sirve — schtasks /Create /XML lo ignora. -->
         <LogonType>S4U</LogonType>
         <RunLevel>LeastPrivilege</RunLevel>
       </Principal>
     </Principals>
     <Settings>
       <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
       <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
       <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
       <StartWhenAvailable>true</StartWhenAvailable>
       <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
       <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
       <RestartOnFailure>
         <Interval>PT1M</Interval>
         <Count>999</Count>
       </RestartOnFailure>
     </Settings>
     <Actions Context="Author">
       <Exec>
         <Command>cmd.exe</Command>
         <Arguments>/c ""C:\Users\gaston\.bun\bin\bun.exe" --env-file="%LOCALAPPDATA%\MangaTracker\prod.env" run src\index.ts >> "%LOCALAPPDATA%\MangaTracker\logs\out.log" 2>> "%LOCALAPPDATA%\MangaTracker\logs\err.log""</Arguments>
         <WorkingDirectory>C:\Users\gaston\Documents\Git\manga-tracker-api</WorkingDirectory>
       </Exec>
     </Actions>
   </Task>
   ```

3. Registrar la tarea (sobrescribe si ya existe) **desde una terminal elevada** — S4U lo exige — y
   devolverle a tu cuenta el permiso de ejecutarla, que ese `/Create` elevado le quita:

   ```powershell
   schtasks /Create /XML MangaTracker-task.xml /TN MangaTracker /F
   icacls "$env:SystemRoot\System32\Tasks\MangaTracker" /grant "$env:USERNAME:(RX)"
   ```

   Sin el `icacls`, la tarea queda propiedad de Administradores con vos en solo lectura, y
   `bun run deploy` (que hace `/End` + `/Run`) necesitaría terminal elevada para siempre. `(RX)` y
   no más: redefinir la tarea sigue exigiendo elevación.

4. `bun run env:pull --prod` escribe `%LOCALAPPDATA%\MangaTracker\prod.env` (el equivalente del
   plist) con `MONGODB_URL` resuelto desde Key Vault. Recién ahí `bun run deploy` (o
   `schtasks /Run /TN MangaTracker` a mano) arranca el backend con esa configuración.

**Verificación:**

- `curl http://127.0.0.1:5150/health` responde.
- `Stop-Process` sobre el PID del proceso `bun.exe` → Task Scheduler lo reinicia solo (según
  `RestartOnFailure`, hasta 999 veces cada 1 minuto).
- Reiniciar Windows e iniciar sesión con el mismo usuario → sin abrir nada, `curl` responde.

**Workflow de desarrollo posterior**, igual que en Mac — sacar la tarea temporalmente para no
colisionar con el puerto:

```powershell
schtasks /End /TN MangaTracker
bun run dev
# ... trabajar ...
schtasks /Run /TN MangaTracker
```

Docs: https://learn.microsoft.com/windows/win32/taskschd/ · https://bun.sh/docs/runtime/http/server

### Fase 4 — Extensión esqueleto (MV3)

> **Estado: hecha y en uso** (código en jul 2026; publicada en la Chrome Web Store el
> 2026-08-10).
> **Decisión: WXT en lugar de CRXJS** — a jul 2026 WXT tiene CLI con soporte Bun nativo,
> manifest auto-generado desde `wxt.config.ts`, entrypoints por archivo y mejor HMR; CRXJS
> exige scaffolding vía npm y manifest manual. Plasmo está en modo mantenimiento.

Nuevo proyecto separado:

```bash
cd /Users/gaston/Documents/Git
bunx wxt@latest init manga-tracker-extension -t react --pm bun
cd manga-tracker-extension && bun install
```

El manifest NO se escribe a mano: se define en `wxt.config.ts` (clave `manifest`) y WXT lo
genera en `.output/<target>/manifest.json`. Configurado:

- `permissions: ["storage", "activeTab", "scripting"]`
- `host_permissions: ["http://localhost:5150/*"]`
- `optional_host_permissions: ["https://*/*", "http://*/*"]`
- `key` fija (pubkey RSA; el `.pem` queda gitignorado) → extension-id estable
  `cfjiinlnepkmlaafdclmlpjbmpofplop`, ya agregado al CORS del backend sin esperar la carga
  manual.

Popup React que hace ping a `GET /health` y muestra estado. Cargar como unpacked
(`.output/chrome-mv3-dev/` en dev) en Brave y Chrome; el id debe coincidir con el calculado.

**Verificación:** popup en ambos navegadores muestra "Conectado".

Docs: https://wxt.dev/guide/installation.html · https://developer.chrome.com/docs/extensions/mv3/intro

### Fase 5 — Handshake end-to-end con botón manual

> **Estado: hecha y en uso** (código en jul 2026; verificada de punta a punta por el uso real,
> que registra lecturas de varios sitios desde agosto).
> Implementado: content script con `registration: "runtime"` (inyectado bajo demanda con
> `activeTab` + `scripting`, devuelve `{title, url}` de la página) y botón "Enviar evento
> test" en el popup que arma el payload con datos reales de la pestaña activa.

Content script inyectado bajo demanda. Botón temporal en el popup "Enviar evento test" que envía un payload dummy. Verificar que llega, se guarda, y que un evento enviado desde Brave se ve al consultar `GET /api/library` desde Chrome (mismo backend).

### Fase 6 — Heurística automática

> **Estado: hecha y en uso** (código en jul 2026). El tracking es
> opt-in por sitio: botón "Trackear este sitio" en el popup → `permissions.request()` del
> origen → el background registra `detector.content.ts` para ese origen
> (`scripting.registerContentScripts`, persistente). Sin capítulo en la URL (páginas
> catálogo/home) nunca se envía evento; con confianza < 0.7 tampoco (queda para la Fase 7).

Pipeline en el content script:

1. `GET /api/adapters/:domain` — si hay adapter, aplicarlo.
2. Si no, correr heurística:
   - Título: `og:title` → `twitter:title` → `<h1>` visible → `document.title` (limpio).
   - Capítulo: regex sobre URL para `/capitulo/N`, `/chapter-N`, `/ch-N`, `/c/N`.
3. Calcular confianza 0-1. Si ≥ 0.7 → enviar evento. Si < 0.7 → Fase 7.
4. Debounce de 2 seg para SPAs (Fase 8).

### Fase 7 — Overlay de calibración

> **Estado (jul 2026): hecha.** Botón "Calibrar detección" en el popup (sitios
> trackeados) → overlay en Shadow DOM (`createShadowRootUi` de WXT,
> `entrypoints/calibration.content/`) → 2 clicks (título y capítulo, selectores con
> `@medv/finder` validados round-trip) → `POST /api/adapters` (upsert por dominio) →
> re-detección inmediata en la pestaña. Complemento: el popup ahora muestra el
> diagnóstico del último intento de detección por pestaña (por qué sí/no se guardó),
> y los números de URL con más de 4 dígitos jamás se usan como capítulo (ids internos).

Componente React en Shadow DOM inyectado por el content script. Estados: "Seleccioná el título" → "Seleccioná el capítulo" → confirmar. Al clickear, generar CSS selector con `@medv/finder`. `POST /api/adapters`.

Docs: https://github.com/antonmedv/finder

### Fase 8 — Detección en SPAs

> **Estado (jul 2026): hecha.** Implementada con el evento `wxt:locationchange` que WXT
> provee en el contexto del content script (cubre pushState/replaceState/popstate), con
> debounce de 2 seg y deduplicación por URL ya reportada.

Interceptar `history.pushState`, `history.replaceState`, evento `popstate`. Re-correr detección con debounce.

### Fase 9 — Deduplicación (solo detección)

- `normalizeSlug()` robusto: `.normalize("NFD").replace(/[\u0300-\u036f]/g, "")` para acentos.
- `GET /api/duplicates`: pares sospechosos, con el motivo del match y la marca de secuela.
- `POST /api/duplicates/merge` · `/unmerge` · `/dismiss`: unir, deshacer y descartar un par.

> **Decisión (v2.2, ago 2026): merge HECHO, por puntero.** La objeción de v2.1 (mover events sería
> un UPDATE sobre un log append-only) era correcta, y se esquiva entera: no se mueve ningún event.
> El manga absorbido guarda `mergedIntoSlug` y pasa a ser un _alias_ — deja de proyectar tarjeta y
> sus events se leen como parte del grupo del canónico (`resolveMangaGroups`, `src/lib/manga-groups.ts`).
> Por eso `unmerge` restaura los dos historiales exactos.
>
> El detonante fue un caso real: "Callate dragona malvada…" y "Cállate, malvado dragón…" (el mismo
> manga en dos sitios) puntúan **0.79** con Levenshtein sobre el slug completo — ni siquiera se
> listaban como sospechosos. `titleSimilarity` empareja tokens de forma difusa y da **0.96**.
> Umbrales: 0.92 une sola la ingestión (con guarda anti-secuela), 0.75 sugiere.
>
> Los títulos en idiomas distintos no los resuelve ninguna heurística local, y **se decidió no
> consultar un catálogo externo** (rompería el local-first): se unen a mano desde el dashboard,
> que acepta cualquier par. `DuplicateDismissal` silencia un par para siempre, y sincroniza como
> unión igual que los events.

### Fase 10 — Dashboard

> **Estado (jul 2026): hecha.** Repo `manga-tracker-dashboard` creado (React 19 + Jotai +
> Vite 8 + react-router 8; tooling Bun/Biome/tsgo/vitest espejo de la extensión). Las tres
> vistas implementadas con tests (22), incluida la corrección manual de nombres
> (`PUT /api/mangas/:id`, Fase 9). `bun run deploy` copia `dist/` a
> `manga-tracker-api/public/` y el backend lo sirve con `serveStatic` de `hono/bun`:
> `/assets/*` + rutas SPA conocidas (`/`, `/manga/:id`, `/duplicates`) — sin wildcard,
> así `/api`, `/docs` y `/openapi.json` conservan sus 404 reales.
>
> **v2 (jul 2026):** biblioteca como grilla de tarjetas con portada (og:image reportada
> por la extensión; fallback por gradiente), orden por última actividad, refresco en
> vivo vía SSE (`GET /api/events/stream` + bus in-process publicado por cada mutación),
> buscador, pestañas de estado (reading/completed/dropped manuales), tags manuales con
> filtro, stats, "Seguir leyendo" (`lastSourceUrl`), y borrado de manga
> (`DELETE /api/mangas/:id`, cascade). `PUT /api/mangas/:id` acepta
> `{canonicalName?, status?, tags?}`.
>
> **Proxy de portadas (jul 2026):** `GET /api/mangas/:id/cover` descarga la portada
> guardada mandando `Referer: https://<sourceDomain del último evento>/` (retry sin
> referer, valida `image/*`, `Cache-Control` de 1 día). Motivo: CDNs con anti-hotlink
> (img2mw.xyz exige el referer de manhwaweb) devuelven 403 al navegador; solo el
> servidor local puede impersonar el referer correcto. El dashboard carga TODAS las
> portadas vía este proxy con `?v=<hash(coverUrl)>` como cache-buster.

Proyecto separado:

```bash
cd /Users/gaston/Documents/Git
bun create vite@latest manga-tracker-dashboard -- --template react-ts
cd manga-tracker-dashboard
bun add jotai
```

`bun run build` → `dist/`. Copiar `dist/` a `manga-tracker-api/public/` y servir con `serveStatic`
de `hono/bun` (no el genérico). Al servirse same-origin desde el backend, no dispara el permiso de
red local de Chrome ni necesita CORS.

Vistas:

- `/` — tabla de librería con filtros por sitio y por antigüedad.
- `/manga/:id` — historial completo.
- `/duplicates` — sugerencias de merge.

### Fase 11 — Export/import (opcional) — ✅ cubierta por el sync a MongoDB

Resuelta de otra forma: en vez de `GET /api/export` + `POST /api/import` sobre un JSON, el
módulo `src/modules/sync/` sincroniza la base con un **MongoDB propio** y la reconstruye con
`POST /api/sync/restore`. Da lo mismo que buscaba el export (portabilidad) y además durabilidad
fuera de la máquina, sin un formato de archivo propio que mantener. Empezó en Azure DocumentDB
(free tier, 32 GB); desde el 2026-08-31 es **MongoDB Atlas M0**, sin cambios de código: el
cluster de Azure dejó de contestar y Atlas habla el mismo protocolo. Apuntar a un cluster vacío
lo repuebla solo, porque el sync es bidireccional y SQLite manda.

Decisiones que quedaron fijadas al implementarla:

- **La nube nunca está en el camino de un request.** SQLite contesta todas las lecturas y
  escrituras. Se descartó el dual-read ("si hay internet leo de Azure") porque sin transacción
  entre archivo local y cluster remoto las copias divergen y la biblioteca pasaría a depender de
  la conectividad.
- **Sincronización bidireccional**, no réplica: cada corrida trae, mezcla y después empuja, así
  cambiar de computador no requiere ninguna acción. Eventos por unión de conjuntos, mangas,
  adapters y pares descartados por `updatedAt` más nuevo, borrado como `deletedAt` (y "volver a
  sugerir" un par como `revokedAt`), documentos identificados por `normalizedSlug`.
- **Nada se borra nunca por estar ausente de un lado.** La primera versión sí lo hacía, y eso
  implicaba que volver a una PC desactualizada y leer un capítulo borraba de la nube lo leído en
  la otra.
- **No se migró a Mongo.** Prisma 7 no soporta MongoDB (la doc oficial manda 6.19), y migrar
  habría implicado degradar Prisma o reescribir los 4 services y el arnés de tests, sin ningún
  problema de escala que lo justifique.
- **`mongodb` estuvo fijado en `^6`** porque el 7.x trae `bson@7`, que reventaba bajo Bun 1.3.
  Desde Bun 1.4 (que implementa lo que faltaba) el driver es 7.x; los dos se mueven juntos.
- **Borrados con doble candado**: base local vacía no pushea, y el push de arranque es aditivo.

## Consideraciones de largo plazo

**Seguridad:**

- Backend bind a `127.0.0.1`, nunca `0.0.0.0`.
- CORS estricto: solo el extension-id de la extensión propia y `http://localhost:5150`.
- Extensión pide `optional_host_permissions` en runtime, no `<all_urls>` en install.

**Rendimiento:**

- Índice compuesto `(mangaId, readAt)` para el query de librería.
- Volumen esperado: decenas de eventos por día, `.db` <5MB con 10k rows.
- Desde v0.1.19 el diseño apunta a 10 000 series y un millón de lecturas: la biblioteca es una
  proyección que mantienen triggers de SQLite y se lee paginada (`bun run bench:library` mide
  cada lectura a esa escala).

**Mantenimiento:**

- `bun outdated` + `bun update` cada 6 meses.
- Si un sitio cambia HTML, la heurística falla, aparece overlay de calibración, se re-aprende con dos clicks.
- El backend corre con el Bun del sistema (LaunchAgent → `bun run src/index.ts`); mantener Bun al día con `bun upgrade`.

**Portabilidad:**

- `.db` es un archivo. Copiar a otra Mac y apuntar el binario ahí = migración completa.

## Referencias

- Bun: https://bun.sh/docs
- Hono: https://hono.dev/docs
- Prisma: https://www.prisma.io/docs
- Prisma + Bun SQLite: https://www.prisma.io/docs/orm/overview/databases/sqlite
- Chrome Extensions MV3: https://developer.chrome.com/docs/extensions
- Chrome Local Network Access: https://developer.chrome.com/blog/local-network-access
- WXT: https://wxt.dev
- React 19: https://react.dev
- launchd: https://www.launchd.info
