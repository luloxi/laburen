# Laburen

Las rutinas de toda la flota de Grok Bot en un lienzo, parte de [Genki](https://genki.lulox.com.ar).
Live: https://laburen.lulox.com.ar (solo la cuenta del dueño).

## Acceso

Solo `lucianoolivabianco@gmail.com`. Las lecturas (`/api/state`) y los cambios (`/api/action`)
piden una sesión verificada: login con Google o la cookie `lulox_sso` de Genki
(`Domain=.lulox.com.ar`, SameSite=Lax, firma HMAC y vencimiento). Sin sesión: 401.
Con otra cuenta: 403. El sync usa únicamente `SYNC_TOKEN`.

Los POST de la UI llevan `X-Laburen: 1` y el Worker exige Origin del mismo sitio
(protección CSRF, además de SameSite=Lax). Lax alcanza para el iframe de Genki
porque ambos viven en `lulox.com.ar`.

- **Worker** (`worker/`): login con Google o con la cookie `lulox_sso` de Genki, rate limit por IP, snapshot en KV.
- **UI** (`src/`): React + Vite, un carril por bot, cada rutina con disparador, estado, prompt y runs.
- **Sync** (`scripts/sync.py`): la fuente de verdad es `/workspace/laburen-data/<agentId>.json`, un export por bot (`{agentId, agentName, exportedAt, routines:[{id, name, state, trigger, cron, lastRun, prompt}]}`). `automation.json` queda solo de respaldo para los bots sin export, que se marcan «sin sincronizar». El `id` de cada rutina es el `routineSlug` de las acciones.

## Cambios (pausar, activar, editar prompt)

Laburen no toca Grok Bot directo. La UI pide el cambio y el Worker hace un `POST` a una rutina webhook
de Grok Bot (`WEBHOOK_URL`), cuyo bot dueño lo aplica. El pedido queda "pedido" hasta que el próximo
sync lo refleja (o vence a las 48 h).

```json
{ "requestId": "uuid", "agentId": "…", "routineSlug": "…", "action": "pause|resume|update",
  "prompt": "solo en update", "requestedAt": "ISO-8601", "requestedBy": "email", "source": "laburen" }
```

Headers: `Authorization: Bearer <WEBHOOK_KEY>`, `X-Automation-Key: <WEBHOOK_KEY>`,
`X-Laburen-Signature: t=<ms>,v1=<hex HMAC-SHA256(WEBHOOK_KEY, "<t>.<raw body>")>`. Timeout 8 s, un intento.

## Secretos (`wrangler secret put`)

`SESSION_SECRET`, `LULOX_SSO_SECRET` (el de Genki), `SYNC_TOKEN`, `WEBHOOK_URL`, `WEBHOOK_KEY`.

## Desarrollo

```sh
pnpm install
pnpm test            # lógica del Worker y lectura de crons
pnpm build && pnpm exec wrangler dev
python3 scripts/sync.py --dry-run
```
