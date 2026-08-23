# Ligo Cash-In Challenge

Implementación del challenge Senior Backend de Ligo.

El servicio procesa recargas de saldo y evita dobles cobros o dobles acreditaciones frente a retries, concurrencia, timeouts y webhooks duplicados.

## Objetivos

- `POST /cash-in`.
- `POST /webhooks/payment`.
- Idempotencia real multi-pod.
- Máquina de estados.
- Webhooks duplicados y fuera de orden.
- Tests unitarios y E2E contra PostgreSQL real.

## Stack

Node.js 26, TypeScript, Express 5, PostgreSQL 16+, `pg`, Zod, Pino, Vitest, Supertest y Docker Compose.

No se utilizan Redis, Kafka, NestJS ni microservicios. PostgreSQL coordina la idempotencia mediante constraints, transacciones y locks.

## Instalación y ejecución

~~~bash
npm install
cp .env.example .env
docker compose up -d postgres postgres-test
npm run db:migrate
npm run dev
~~~

API: `http://localhost:3000`. Health check: `GET /health`.
La base de desarrollo usa `5432`; la base de pruebas usa `5433`.

## Arquitectura

~~~text
Cliente -> Express API -> Payment Provider Adapter
             |                    |
             v                    v
         PostgreSQL <--------- Webhooks
             |
             +-- operations
             +-- wallets
             +-- ledger_entries
             +-- webhook_events
~~~

Varias instancias de Express comparten PostgreSQL. Ninguna garantía crítica depende de memoria local.

## API

### `POST /cash-in`

Header obligatorio: `Idempotency-Key: <UUID>`.

~~~json
{
  "user_id": "usr_abc123",
  "amount": "100.00",
  "currency": "PEN",
  "payment_method": "card_xyz"
}
~~~

Respuesta exitosa (`200`):

~~~json
{
  "operation_id": "op_9f8e7d",
  "status": "completed",
  "amount": "100.00",
  "currency": "PEN",
  "new_balance": "350.00"
}
~~~

Respuestas: `200` completado, `202` en proceso o desconocido, `409` clave reutilizada con otro payload y `422` rechazo del proveedor.

### `POST /webhooks/payment`

Valida HMAC-SHA256 mediante `X-Webhook-Signature`.

~~~json
{
  "event_id": "evt_success_1",
  "payment_id": "pay_123",
  "idempotency_key": "8e67b173-dea2-47ce-a519-dda40d60f4f9",
  "event_type": "payment.succeeded",
  "amount": "100.00",
  "currency": "PEN"
}
~~~

`GET /operations/:operationId` es un endpoint auxiliar para consultar operaciones.

## Idempotencia

1. `operations.idempotency_key` tiene constraint `UNIQUE` en PostgreSQL.
2. Se persiste un hash del payload; la misma clave con datos diferentes devuelve `409`.
3. `ledger_entries.operation_id` también es `UNIQUE`; una operación solo acredita una vez.
4. El mismo idempotency key se envía al proveedor.

Un retry seguro reutiliza la clave original. Nunca se genera una clave nueva después de un timeout.

## Máquina de estados y timeout

~~~text
PENDING -> PROCESSING -> PROVIDER_CONFIRMED -> COMPLETED
              |
              +-------> UNKNOWN

PENDING / PROCESSING / UNKNOWN -> FAILED
~~~

Si el proveedor cobra pero la respuesta se pierde, la operación pasa a `UNKNOWN`. No se asume que falló. Se recupera usando la misma clave, consultando al proveedor o mediante un webhook firmado.

## Concurrencia y saldo

La acreditación ocurre en una transacción PostgreSQL que:

1. Bloquea la wallet con `SELECT FOR UPDATE`.
2. Inserta el ledger con `ON CONFLICT DO NOTHING`.
3. Actualiza el saldo solo si se creó el ledger.
4. Marca la operación como `COMPLETED`.

La llamada de red ocurre fuera de la transacción. Los montos se almacenan como unidades menores enteras, nunca como `float`.

## Webhooks duplicados y fuera de orden

`provider_event_id` es la clave primaria de `webhook_events`.

- Duplicados: se aceptan, pero no se reprocesan.
- Fuera de orden: las transiciones inválidas se ignoran.
- Posteriores a `COMPLETED`: no pueden revertir el pago.
- Antes de la respuesta HTTP: se correlacionan por `payment_id` o `idempotency_key`.
- Con monto o moneda incorrectos: se rechazan dentro de la transacción.

## Persistencia

- `operations`: intención, hash, estado y respuesta.
- `wallets`: saldo por usuario y moneda.
- `ledger_entries`: movimientos financieros idempotentes.
- `webhook_events`: deduplicación y auditoría.

## Proveedor simulado

`InMemoryPaymentProvider` reproduce `success`, `declined`, `timeout-after-charge` y consulta por idempotency key. En producción se reemplaza por un adapter real con el mismo contrato.

## Tests

Unit tests, sin PostgreSQL:

~~~bash
npm test
~~~

E2E con Express, Supertest y PostgreSQL real:

- Cash-in exitoso y retry idempotente.
- Payload diferente con la misma clave.
- 20 requests concurrentes entre dos instancias.
- Timeout sin doble cargo.
- Webhooks duplicados y fuera de orden.
- Proveedor rechazando pagos.
- Integridad del ledger y del saldo.

~~~bash
npm run test:e2e
npm run test:all
~~~

Resultado verificado: **13 tests pasando**.

## Quality gates y observabilidad

~~~bash
npm run typecheck
npm run build
npm run test:all
~~~

Cada request recibe o propaga `X-Correlation-Id`. Pino registra ruta, método, status, duración y request id.

## Decisiones y trade-offs

- PostgreSQL en lugar de memoria o Redis: constraints y transacciones fuertes para dinero.
- SQL explícito en lugar de ORM: locks y límites transaccionales visibles.
- `UNKNOWN`: un timeout no demuestra que el proveedor no haya cobrado.
- Ledger único: el crédito queda idempotente.
- Sin cola: para 3–4 horas, retry seguro y webhook son suficientes.

No existe una transacción distribuida entre PostgreSQL y el proveedor externo. La solución usa estados intermedios, idempotencia del proveedor y reconciliación. Para mayor escala se añadirían outbox, workers, circuit breaker, rate limiting y particionamiento.

## Uso de IA y defensa

El registro de prompts, correcciones y decisiones está en [docs/ai-log.md](docs/ai-log.md). Las preguntas y respuestas de defensa están en [docs/defense.md](docs/defense.md).

Preguntas principales:

1. ¿Qué garantiza que cinco pods procesen una sola vez la misma clave?
2. ¿Qué ocurre si el proveedor cobra y luego hay timeout?
3. ¿Por qué no se mantiene una transacción durante la llamada externa?
4. ¿Cómo se evita el race condition del saldo?
5. ¿Cómo se procesan webhooks duplicados y fuera de orden?
6. ¿Qué pidió el agente de IA y qué se corrigió?
7. ¿Cuándo usar Redis y cuándo PostgreSQL?
8. ¿Qué cambiaría para un millón de operaciones diarias?

## Scripts

~~~text
npm run dev          Desarrollo con Node 26 watch mode
npm run db:migrate   Ejecutar migraciones
npm test             Tests unitarios
npm run test:e2e     Tests E2E contra PostgreSQL
npm run test:all     Unit tests + E2E
npm run typecheck    Verificación TypeScript
npm run build        Compilación a dist/
npm start            Ejecutar build compilado
~~~
