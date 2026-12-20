import express, { type Express, type Request, type Response } from "express";
import { getAdapter, listAdapters } from "./adapters/index.js";
import {
  createEmaClient,
  ingestOrder,
  verifyBearerOrQueryToken,
  type ErpPlatformId,
  type OrderStore,
  type TenantConfig,
  type TenantStore,
} from "./core/index.js";

export interface ErpServerOptions {
  tenantStore: TenantStore;
  orderStore: OrderStore;
  adminToken?: string;
  emaBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export function createErpApp(options: ErpServerOptions): Express {
  const app = express();
  const fetchImpl = options.fetchImpl ?? fetch;
  const adminToken = options.adminToken ?? "";

  app.use(express.json({ limit: "2mb" }));

  function requireAdmin(req: Request, res: Response): boolean {
    const ok = verifyBearerOrQueryToken(
      req.header("authorization"),
      typeof req.query.token === "string" ? req.query.token : undefined,
      adminToken,
    );
    if (!ok) {
      res.status(401).json({ ok: false, error: "Unauthorized" });
      return false;
    }
    return true;
  }

  // Health & supported ERP platforms
  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      service: "ema-erp-connectors",
      version: "1.0.0",
      platforms: listAdapters(),
      tenants: options.tenantStore.list().length,
    });
  });

  // Multi-tenant management (admin-authenticated)
  app.get("/tenants", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const redacted = options.tenantStore.list().map((t) => ({
      id: t.id,
      name: t.name,
      platform: t.platform,
      shippingMethodId: t.shippingMethodId,
      shippingMethodName: t.shippingMethodName,
      cutoff: t.cutoff,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    }));
    res.json({ ok: true, tenants: redacted });
  });

  app.post("/tenants", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const body = req.body as Partial<TenantConfig> | undefined;
    if (!body?.id || !body?.name || !body?.platform || !body?.emaApiKey) {
      res.status(400).json({ ok: false, error: "Missing required fields: id, name, platform, emaApiKey" });
      return;
    }
    if (!getAdapter(body.platform)) {
      res.status(400).json({ ok: false, error: `Unsupported ERP platform: ${body.platform}` });
      return;
    }
    const saved = options.tenantStore.upsert({
      id: body.id,
      name: body.name,
      platform: body.platform as ErpPlatformId,
      emaApiKey: body.emaApiKey,
      emaBaseUrl: body.emaBaseUrl || options.emaBaseUrl,
      shippingMethodId: body.shippingMethodId,
      shippingMethodName: body.shippingMethodName,
      cutoff: body.cutoff,
      goodsBlockKeywords: body.goodsBlockKeywords,
      credentials: body.credentials ?? {},
    });
    res.status(201).json({ ok: true, tenant: { id: saved.id, name: saved.name, platform: saved.platform } });
  });

  app.delete("/tenants/:tenantId", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const deleted = options.tenantStore.delete(String(req.params.tenantId ?? ""));
    res.status(deleted ? 200 : 404).json({ ok: deleted });
  });

  app.get("/orders/:tenantId", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const tenantId = String(req.params.tenantId ?? "");
    const tenant = options.tenantStore.get(tenantId);
    if (!tenant) {
      res.status(404).json({ ok: false, error: "Tenant not found" });
      return;
    }
    res.json({ ok: true, orders: options.orderStore.listByTenant(tenantId) });
  });

  // Shared ERP sync runner for /sync/{economic,uniconta,dinero,billy}/:tenantId
  async function handleErpSync(expectedPlatform: ErpPlatformId, req: Request, res: Response) {
    if (!requireAdmin(req, res)) return;
    const tenantId = String(req.params.tenantId ?? "");
    const tenant = options.tenantStore.get(tenantId);
    if (!tenant) {
      res.status(404).json({ ok: false, error: "Tenant not found" });
      return;
    }
    if (tenant.platform !== expectedPlatform) {
      res.status(400).json({
        ok: false,
        error: `Tenant ${tenant.id} is configured for ${tenant.platform}, not ${expectedPlatform}`,
      });
      return;
    }

    const adapter = getAdapter(expectedPlatform);
    if (!adapter) {
      res.status(404).json({ ok: false, error: `Unknown ERP platform: ${expectedPlatform}` });
      return;
    }

    try {
      const orders = await adapter.fetchPendingOrders(tenant, fetchImpl);
      const results = [];
      for (const order of orders) {
        const outcome = await ingestOrder(tenant, order, {
          orderStore: options.orderStore,
          fetchImpl,
          writeBackTracking: (o, s) => adapter.writeBackTracking(tenant, o, s, fetchImpl),
        });
        results.push({ orderId: order.orderId, orderReference: order.orderReference, ...outcome });
      }
      res.json({ ok: true, platform: expectedPlatform, tenantId: tenant.id, fetched: orders.length, results });
    } catch (err) {
      const message = err instanceof Error ? err.message : "ERP sync failed";
      res.status(502).json({ ok: false, error: message });
    }
  }

  app.post("/sync/economic/:tenantId", (req, res) => handleErpSync("economic", req, res));
  app.post("/sync/uniconta/:tenantId", (req, res) => handleErpSync("uniconta", req, res));
  app.post("/sync/dinero/:tenantId", (req, res) => handleErpSync("dinero", req, res));
  app.post("/sync/billy/:tenantId", (req, res) => handleErpSync("billy", req, res));

  // Label proxy endpoint (PDF / ZPL)
  app.get("/labels/:tenantId/:trackingNumber.:format", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const tenant = options.tenantStore.get(String(req.params.tenantId ?? ""));
    if (!tenant) {
      res.status(404).json({ ok: false, error: "Tenant not found" });
      return;
    }
    const rawFormat = String(req.params.format ?? "pdf").toLowerCase();
    if (rawFormat !== "pdf" && rawFormat !== "zpl") {
      res.status(400).json({ ok: false, error: "Unsupported label format; use pdf or zpl" });
      return;
    }
    const client = createEmaClient({
      baseUrl: tenant.emaBaseUrl || options.emaBaseUrl,
      apiKey: tenant.emaApiKey,
      fetchImpl,
    });
    const label = await client.label(String(req.params.trackingNumber ?? ""), rawFormat);
    if (!label.ok) {
      res.status(label.status || 502).json({ ok: false, error: label.error });
      return;
    }
    res.setHeader("Content-Type", label.contentType);
    res.send(Buffer.from(label.body));
  });

  return app;
}
