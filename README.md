# TeamSpeak Frontend

Frontend del salón de estudio colaborativo en tiempo real.

## Stack

- React 19 y TypeScript.
- Vite.
- Tailwind CSS 4.
- Vitest, Testing Library y cobertura LCOV.
- Vercel para despliegue.

## Desarrollo local

```bash
cp .env.example .env
npm install
npm run dev
```

La aplicación utiliza por defecto:

- API: `http://localhost:10000`.
- Realtime: `http://localhost:10001`.

## Validación

```bash
npm run validate
```

El comando ejecuta typecheck, pruebas con cobertura y build. El reporte LCOV se
genera en `coverage/lcov.info` y se consume en SonarQube Cloud desde GitHub Actions.

Para ejecutar la auditoría E2E en Chromium de escritorio y móvil:

```bash
npm run test:e2e
```

Playwright levanta Vite automáticamente en `http://127.0.0.1:4173` y conserva
trazas, videos y capturas sólo cuando una prueba falla.

## Despliegue

El repositorio está preparado para Vercel. Configura las variables `VITE_API_URL` y
`VITE_REALTIME_URL` en el proyecto de Vercel usando las URLs públicas de Render.

No guardes secretos en variables `VITE_*`: Vite las expone al navegador.

## Comandos Docker

El frontend también incluye un `Dockerfile` reproducible para validar la misma
construcción en local:

```bash
make docker-build
make docker-run
```

La aplicación queda disponible en `http://localhost:8080`. Para detener el
contenedor ejecuta:

```bash
make docker-stop
```

Para levantar frontend, API y realtime juntos, ejecuta desde el repositorio
`backend`:

```bash
docker compose up --build
```

La aplicación queda disponible en `http://localhost:8080` y la API en
`http://localhost:10000`.

Puedes cambiar las URLs públicas usadas durante el build con:

```bash
make docker-build \
  VITE_API_URL=https://teamspeak-backend-api.onrender.com \
  VITE_REALTIME_URL=https://teamspeak-backend-realtime.onrender.com
```

## Flujo trunk-based

Los cambios se integran en `main` mediante Pull Requests pequeños. Cada PR debe
usar Conventional Commits, pasar el workflow de CI y contar con una aprobación
antes de fusionarse mediante **Squash and merge**.

## Navegación SPA

Requiere Node 24. Usa `npm ci` para una instalación reproducible.
La aplicación inicia en `/login` y mantiene un flujo SPA centrado en
autenticación, perfil, salas, ayuda y accesibilidad. Mientras el backend de
identidad no está disponible, `src/services/auth.ts` ofrece un mock local
documentado para probar el flujo completo de registro, username, sesión y
cierre de sesión. No debe usarse como almacenamiento de credenciales en
producción.

### Navegación

| Ruta | Pantalla |
| --- | --- |
| `/login`, `/registro` | Ingreso y registro según Figma |
| `/` | Redirección al ingreso |
| `/completar-username`, `/perfil` | Completar username y perfil protegido |
| `/dashboard` | Mis salas |
| `/salas/:id` | Estructura de sala, participantes y chat plegables, salida al panel |
| `/ayuda`, `/accesibilidad` | Apoyo |
| Cualquier otra | 404 con retorno al ingreso |

Las pantallas de cuentas y salas validan los datos disponibles en el navegador.
El mock de autenticación crea una sesión pendiente después del registro, obliga
a completar el username antes de entrar al dashboard y protege las rutas
privadas. La creación de salas, participantes y mensajes continúa siendo local;
la sesión real deberá sustituirse por endpoints del backend.

### Diseño

Referencia: [Figma Salón](https://www.figma.com/design/WHh4b0fAkGJeuUR4IBsvlc/TeamSpeak-UX-UI-Flow?node-id=7-134).
Se revisaron ingreso `7:164`, registro `78:105`, dashboard `7:218`, estado vacío
`73:726`, sala `7:297`, fundamentos `7:26` y flujo `9:20`.
Inter y Source Sans 3 se distribuyen localmente mediante Fontsource. Los SVG en
`public/assets/figma` proceden del diseño y no dependen de URLs temporales.
Colores y componentes compartidos están en `src/index.css`.
Ayuda, perfil, accesibilidad y 404 aplican la guía visual; no hay frames
específicos de estas pantallas en las páginas de Figma revisadas.

### Compose y despliegue

Clona ambos repositorios como carpetas hermanas `frontend` y `backend`. Desde
`backend`, copia `.env.example` a `.env`, `backend-api/.env.example` a
`backend-api/.env` y `backend-realtime/.env.example` a `backend-realtime/.env`.
Completa las credenciales Firebase solamente en el archivo local de la API.
Ejecuta `docker compose up --build`. Frontend: `http://localhost:8080`;
API: `http://localhost:10000`. Sin credenciales válidas la API responde error
controlado y la pantalla permite reintentar; no sustituye el dato por uno local.

En Vercel configura `VITE_API_URL=https://teamspeak-backend-api.onrender.com`
y vuelve a construir. En Render configura `CORS_ORIGINS` con el origen exacto
de Vercel y sus previews autorizadas. Las variables Vite se incorporan al build;
modificarlas en un contenedor ya construido no cambia el bundle.

La matriz y las limitaciones de evidencia están en [docs/sprint0-evidence.md](docs/sprint0-evidence.md).


### Señalización A/V de la sala (TS-03)

Tras confirmar el ingreso, el cliente consume `webrtc:config` para configurar
STUN/TURN. El gateway retransmite `webrtc:offer`, `webrtc:answer` y
`webrtc:ice-candidate` con un `fromUserId` autenticado. El frontend añade
`toUserId` al payload junto con `description` (SDP) o `candidate` (ICE).
Cada cliente procesa solo señales dirigidas a su UID y procedentes de un
participante presente. El UID menor inicia la negociación, con transceptores
para micrófono, cámara y pantalla en ese orden.

Para investigar una llamada con medios bloqueados, filtra la consola de Chrome
por `[WebRTC]`. Los registros indican el estado de conexión/ICE, tipos de
candidatos disponibles, la operación fallida, el tipo de par ICE seleccionado,
los fallos de captura y las pistas recibidas; no incluyen UID, dirección IP,
SDP ni credenciales. Un par seleccionado con tipo `relay` confirma que el
navegador está usando TURN. `chrome://webrtc-internals`
permite revisar más detalles de la sesión, pero sus exportaciones pueden incluir
datos de red; revísalas antes de compartirlas.

Para comprobar medios reales, abre la misma sala con dos cuentas verificadas
y concede permisos en cada dispositivo. Usa HTTPS si accedes desde otro
dispositivo. La captura de pantalla depende del soporte de `getDisplayMedia`
en el navegador. Al cerrar la sala se detienen las pistas locales y se cierran
las conexiones P2P.
