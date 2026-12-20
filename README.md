# EMA Kurer ApS — ERP Connectors

Multi-tenant koblinger mellem danske regnskabssystemer og EMA Kurer Customer API v1. Ordrer/fakturaer hentes, filtreres (forsendelsesmetode, Sjællands-dækning, cut-off, varer), oprettes som EMA-forsendelse, og trackingnummer + sporingslink skrives tilbage i ERP.

## Platforme

| id | System | Auth | Kilde | Write-back |
|---|---|---|---|---|
| `economic` | Visma e-conomic | `X-AppSecretToken` + `X-AgreementGrantToken` | `/orders/sent`, `/orders/drafts`, `/invoices/drafts` | PUT på dokumentet |
| `uniconta` | Uniconta | Basic eller Bearer + `CompanyId` | OData `DebtorOrderClient` (+ linjer) | PATCH `YourRef`/`Remark`/eget felt |
| `dinero` | Dinero (REST API v1) | `Bearer` (direkte `accessToken` eller OAuth2-tokenbytte) + `organizationId` | `GET /v1/{organizationId}/invoices` → `/invoices/{guid}` → `/contacts/{guid}` | PUT `/v1/{organizationId}/invoices/{guid}` med opdateret `Comment` og aktuel `Timestamp` |
| `billy` | Billy (REST API v2) | `X-Access-Token` + `organizationId` | `GET /v2/invoices?organizationId=&state=` → `/v2/contacts/{id}` (+ `/v2/invoiceLines`) | PUT `/v2/invoices/{id}` med `contactMessage` |

## Endpoints

- `GET /health` — status og alle 4 platforme (`economic`, `uniconta`, `dinero`, `billy`).
- `GET/POST/DELETE /tenants` — admin (Bearer `ERP_ADMIN_TOKEN`). Credentials redigeres i svar og krypteres på disk (AES-256-GCM via `TENANT_ENCRYPTION_KEY`).
- `POST /sync/economic/:tenantId`, `/sync/uniconta/:tenantId`, `/sync/dinero/:tenantId`, `/sync/billy/:tenantId` — kør synkronisering.

## Tenant credentials

**Dinero**
- `organizationId` (påkrævet)
- enten `accessToken`, eller `clientId` + `clientSecret` + `apiKey` → token hentes fra `https://authz.dinero.dk/dineroapi/oauth/token` (grant_type=password, scope "read write", API-nøglen som username/password, Basic clientId:clientSecret). Token caches i hukommelsen til udløb.
- valgfrit: `statusFilter` (standard `Draft`), `changesSince`, `referencePrefix` (standard `DIN`), `baseUrl`, `tokenUrl`.
- Bemærk: Dinero tillader kun redigering af kladder; bogførte fakturaer får derfor ikke write-back (returnerer `writtenBack: false`).

**Billy**
- `organizationId`, `accessToken` (påkrævet)
- valgfrit: `state` (standard `approved`), `fetchInvoiceLines` (`false` slår linjeopslag fra), `referencePrefix` (standard `BIL`), `baseUrl`.

Forsendelsesmetode matches mod fakturaens beskrivelse/kommentar (Dinero: `Description`/`ExternalReference`/`Comment`; Billy: `lineDescription`/`contactMessage`) — f.eks. "EMA Kurer".

## Udvikling

```bash
npm install
npm run typecheck
npm test
npm run build
```
